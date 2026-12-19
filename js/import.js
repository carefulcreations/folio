// Turns a file from the device into a book, plus the final save step.
import { uid, loadScript, checkAbort, hashHue } from './util.js';
import { sanitizeHtml, htmlStats, stripStyles } from './sanitize.js';
import { textToBlocks, chaptersFromBlocks, rtfToText, normalizeText } from './text.js';
import { addBook } from './db.js';

const MAX_FILE = 300 * 1024 * 1024;

const stripExt = (n) => (n || '').replace(/\.[a-z0-9]{1,6}$/i, '').replace(/[_]+/g, ' ').trim();

function sniff(bytes) {
  const b = new Uint8Array(bytes.slice(0, 8));
  const s = String.fromCharCode(...b);
  if (s.startsWith('%PDF')) return 'pdf';
  if (b[0] === 0x50 && b[1] === 0x4b) return 'zip';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image';
  if (s.startsWith('\x89PNG') || s.startsWith('GIF8') || s.startsWith('RIFF') || s.startsWith('BM')) return 'image';
  if (s.slice(4, 8) === 'ftyp') return 'image'; // heic/avif
  if (s.startsWith('{\\rtf')) return 'rtf';
  return null;
}

function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
  const utf = new TextDecoder('utf-8').decode(u8);
  const bad = (utf.match(/�/g) || []).length;
  return bad > utf.length * 0.001 ? new TextDecoder('windows-1252').decode(u8) : utf;
}

function looksBinary(buf) {
  const u8 = new Uint8Array(buf.slice(0, 4096));
  let ctrl = 0;
  for (const c of u8) if (c === 0 || (c < 9) || (c > 13 && c < 32)) ctrl++;
  return ctrl > u8.length * 0.05;
}

// ---------------------------------------------------------------- files

/** ui: { signal, progress(label, frac), confirm(title, msg, okLabel) } */
export async function importFile(file, ui) {
  if (file.size > MAX_FILE) throw new Error('That file is larger than 300 MB, which is too big to convert on a phone.');
  ui.progress(`Opening ${file.name || 'file'}`, 0.02);
  const buf = await file.arrayBuffer();
  return importBytes(buf, { name: file.name, type: file.type, source: file.name }, ui);
}

async function importBytes(buf, { name, type = '', source }, ui) {
  checkAbort(ui.signal);
  const ext = (name || '').split('.').pop().toLowerCase();
  const kind = sniff(buf);
  const title = stripExt(name) || 'Untitled';

  if (kind === 'pdf' || type === 'application/pdf') {
    const { importPdf } = await import('./pdf.js');
    return save(await importPdf(buf, { name: title, ...ui }), source);
  }
  if (kind === 'zip' || ext === 'epub' || type === 'application/epub+zip') {
    const { importEpub } = await import('./epub.js');
    return save(await importEpub(buf, { name: title, ...ui }), source);
  }
  if (kind === 'image' || type.startsWith('image/')) {
    throw new Error('Folio opens books and documents, not pictures. Try a PDF, EPUB or text file.');
  }
  if (looksBinary(buf)) {
    if (ext === 'docx' || ext === 'doc') throw new Error('Word files aren’t supported yet. In Word or Pages, use Export → PDF and open that instead.');
    if (ext === 'mobi' || ext === 'azw' || ext === 'azw3') throw new Error('Kindle files are locked to Kindle apps. Use a PDF or EPUB version instead.');
    throw new Error('Folio can’t read this kind of file. Try a PDF, EPUB, text or HTML file.');
  }
  const text = decodeText(buf);
  if (kind === 'rtf' || ext === 'rtf') return importText(rtfToText(text), title, ui, source);
  if (/html?|xhtml/.test(ext) || /html/.test(type) || /^\s*(<!doctype html|<html)/i.test(text.slice(0, 500))) {
    return importHtml(text, { fallbackTitle: title, source }, ui);
  }
  return importText(text, title, ui, source, { markdown: /^(md|markdown)$/.test(ext) ? true : undefined });
}

// ---------------------------------------------------------------- text & html

async function importText(text, title, ui, source, opts = {}) {
  text = normalizeText(text || '');
  if (!text.trim()) throw new Error('There’s no text to make a book from.');
  ui.progress('Formatting', 0.4);
  const blocks = textToBlocks(text, opts.markdown === undefined ? undefined : { markdown: opts.markdown });
  if (!title) {
    const firstLine = text.trim().split('\n')[0].replace(/^#+\s*/, '').trim();
    title = firstLine.length <= 80 ? firstLine : firstLine.slice(0, 60).replace(/\s+\S*$/, '') + '…';
  }
  const { chapters, toc } = chaptersFromBlocks(blocks, title);
  return save({ title, author: '', chapters, toc, kind: 'text' }, source);
}

async function importHtml(html, { fallbackTitle, source }, ui) {
  ui.progress('Finding the article', 0.4);
  await loadScript('vendor/Readability.js');
  const doc = new DOMParser().parseFromString(stripStyles(html), 'text/html'); // inert: scripts don't run
  for (const a of doc.querySelectorAll('a[href]')) if (a.getAttribute('href').startsWith('#')) a.removeAttribute('href');
  const docTitle = doc.title;
  let article = null;
  try {
    article = new window.Readability(doc, { charThreshold: 300, keepClasses: false }).parse();
  } catch { /* fall through */ }
  let content = article?.content;
  if (!content || (article.textContent || '').trim().length < 200) content = doc.body?.innerHTML || '';
  const box = new DOMParser().parseFromString(`<div>${content}</div>`, 'text/html');
  for (const a of box.querySelectorAll('a[href]')) {
    if (!/^https:\/\//i.test(a.getAttribute('href'))) a.removeAttribute('href');
  }
  // Mark headings so they split chapters and appear in contents.
  let n = 0;
  const heads = [...box.querySelectorAll('h1, h2, h3')];
  heads.forEach((hEl) => hEl.setAttribute('id', 'f-w' + n++));
  const title = (article?.title || docTitle || fallbackTitle || 'Web article').trim().slice(0, 200);
  const byline = (article?.byline || '').replace(/\s+/g, ' ').trim();
  const author = (byline && byline.length <= 80 && byline !== byline.toUpperCase() ? byline : '') ||
    (article?.siteName || '').trim().slice(0, 80);
  const htmlStr = box.body.firstElementChild.innerHTML;

  const { chapters, toc } = splitHtmlByHeadings(htmlStr, title);
  return save({ title, author, chapters, toc, kind: 'html' }, source);
}

/** Split long HTML at top-level h1/h2 when the article is long enough to deserve chapters. */
function splitHtmlByHeadings(html, title) {
  const t = document.createElement('template');
  t.innerHTML = sanitizeHtml(html);
  const root = t.content;
  // Flatten wrappers (<section>, Readability's page div) so headings sit at the top level.
  for (const s of [...root.querySelectorAll('section, article')]) s.replaceWith(...s.childNodes);
  while (root.children.length === 1 && /^(DIV|SECTION|ARTICLE|MAIN)$/.test(root.firstElementChild.tagName) && !root.firstElementChild.id) {
    root.firstElementChild.replaceWith(...root.firstElementChild.childNodes);
  }
  const words = (root.textContent.match(/\S+/g) || []).length;
  const tops = [...root.children].filter((el) => /^H[12]$/.test(el.tagName));
  const toc = [];
  if (words < 5000 || tops.length < 2) {
    toc.push({ title, level: 0, ch: 0, anchor: null });
    for (const hEl of root.querySelectorAll('h2, h3')) toc.push({ title: hEl.textContent.trim().slice(0, 150), level: 1, ch: 0, anchor: hEl.id });
    return { chapters: [{ title, html: t.innerHTML }], toc };
  }
  const chapters = [];
  let cur = { title, nodes: [] };
  for (const node of [...root.childNodes]) {
    if (node.nodeType === 1 && /^H[12]$/.test(node.tagName)) {
      if (cur.nodes.some((x) => x.textContent.trim())) chapters.push(cur);
      cur = { title: node.textContent.trim().slice(0, 150) || title, nodes: [] };
    }
    cur.nodes.push(node);
  }
  chapters.push(cur);
  const out = chapters.map((c, i) => {
    const box = document.createElement('div');
    box.append(...c.nodes);
    toc.push({ title: c.title, level: 0, ch: i, anchor: null });
    for (const hEl of box.querySelectorAll('h3')) toc.push({ title: hEl.textContent.trim().slice(0, 150), level: 1, ch: i, anchor: hEl.id });
    return { title: c.title, html: box.innerHTML };
  });
  return { chapters: out, toc };
}

// ---------------------------------------------------------------- save

export async function save(book, source) {
  const chapters = [];
  const keep = []; // old chapter index → new index (empty sections are dropped)
  let totalChars = 0, totalWords = 0;
  for (const c of book.chapters) {
    const html = sanitizeHtml(c.html || '');
    const st = htmlStats(html);
    if (!st.chars && !/<img/i.test(html)) { keep.push(-1); continue; }
    keep.push(chapters.length);
    chapters.push({ title: (c.title || '').slice(0, 200), html, chars: st.chars, words: st.words });
    totalChars += st.chars;
    totalWords += st.words;
  }
  if (!chapters.length || totalChars < 1) throw new Error('No readable text was found in that.');
  // A contents entry pointing at a dropped section moves to the next kept one.
  for (let i = keep.length - 2; i >= 0; i--) if (keep[i] === -1 && keep[i + 1] !== -1) keep[i] = keep[i + 1];
  let toc = (book.toc || []).map((t) => ({ ...t, ch: keep[t.ch] })).filter((t) => t.ch >= 0 && t.ch < chapters.length && t.title);
  if (!toc.length) toc = chapters.map((c, ch) => ({ title: c.title || `Section ${ch + 1}`, level: 0, ch, anchor: null }));

  const id = uid();
  const now = Date.now();
  const meta = {
    id,
    title: (book.title || 'Untitled').slice(0, 200),
    author: (book.author || '').slice(0, 200),
    kind: book.kind,
    source: (source || '').slice(0, 500),
    cover: book.cover || null,
    hue: hashHue(book.title || id),
    addedAt: now,
    lastOpened: 0,
    chapters: chapters.map((c) => ({ title: c.title, chars: c.chars, words: c.words })),
    toc: toc.slice(0, 3000).map((t) => ({ title: t.title.slice(0, 200), level: t.level || 0, ch: t.ch, anchor: t.anchor || null })),
    totalChars,
    totalWords,
    progress: { ch: 0, off: 0, pct: 0 },
    bookmarks: [],
    highlights: [],
  };
  await addBook(meta, { id, chapters: chapters.map((c) => ({ html: c.html })) });
  try { await navigator.storage?.persist?.(); } catch { /* optional */ }
  return meta;
}
