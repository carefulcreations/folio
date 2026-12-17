// Entry points for every way a book can arrive, plus the final save step.
import { uid, loadScript, checkAbort, hashHue } from './util.js';
import { sanitizeHtml, htmlStats, stripStyles } from './sanitize.js';
import { textToBlocks, chaptersFromBlocks, rtfToText, normalizeText } from './text.js';
import { addBook } from './db.js';

const MAX_FILE = 300 * 1024 * 1024;
const MAX_FETCH = 200 * 1024 * 1024;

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

async function importBytes(buf, { name, type = '', source, url }, ui) {
  checkAbort(ui.signal);
  const ext = (name || '').split('.').pop().toLowerCase();
  const kind = sniff(buf);
  const title = stripExt(name) || 'Untitled';

  if (kind === 'pdf' || type === 'application/pdf') {
    const { importPdf } = await import('./pdf.js');
    return save(await importPdf(buf, { name: title, ...ui }), source, url);
  }
  if (kind === 'zip' || ext === 'epub' || type === 'application/epub+zip') {
    const { importEpub } = await import('./epub.js');
    return save(await importEpub(buf, { name: title, ...ui }), source, url);
  }
  if (kind === 'image' || type.startsWith('image/')) {
    return importImages([new Blob([buf], { type })], title, ui, source);
  }
  if (looksBinary(buf)) {
    if (ext === 'docx' || ext === 'doc') throw new Error('Word files aren’t supported yet. In Word or Pages, use Export → PDF and open that instead.');
    if (ext === 'mobi' || ext === 'azw' || ext === 'azw3') throw new Error('Kindle files are locked to Kindle apps. Use a PDF or EPUB version instead.');
    throw new Error('Folio can’t read this kind of file. Try a PDF, EPUB, text, or a photo of the page.');
  }
  const text = decodeText(buf);
  if (kind === 'rtf' || ext === 'rtf') return importText(rtfToText(text), title, ui, source);
  // Podcast feeds and transcript files (.vtt / .srt / Podcasting 2.0 JSON)
  const pod = await import('./podcast.js');
  if (url && pod.looksLikeFeed(text)) {
    const err = new Error('That’s a podcast feed.');
    err.podcastFeed = url;
    throw err;
  }
  if (/^(vtt|srt)$/.test(ext) || pod.looksLikeTranscript(text) || (ext === 'json' && /"segments"\s*:/.test(text.slice(0, 2000)))) {
    ui.progress('Formatting the transcript', 0.5);
    return pod.bookFromTranscript(text, { title, typeHint: ext, source, url });
  }
  if (/html?|xhtml/.test(ext) || /html/.test(type) || /^\s*(<!doctype html|<html)/i.test(text.slice(0, 500))) {
    return importHtml(text, { url, fallbackTitle: title, source }, ui);
  }
  return importText(text, title, ui, source, { markdown: /^(md|markdown)$/.test(ext) ? true : undefined });
}

// ---------------------------------------------------------------- text & html

export async function importText(text, title, ui, source = 'Pasted text', opts = {}) {
  text = normalizeText(text || '');
  if (!text.trim()) throw new Error('There’s no text to make a book from.');
  const pod = await import('./podcast.js');
  if (pod.looksLikeTranscript(text.trimStart())) return pod.bookFromTranscript(text, { title: title || 'Transcript', source });
  ui.progress('Formatting', 0.4);
  const blocks = textToBlocks(text, opts.markdown === undefined ? undefined : { markdown: opts.markdown });
  if (!title) {
    const firstLine = text.trim().split('\n')[0].replace(/^#+\s*/, '').trim();
    title = firstLine.length <= 80 ? firstLine : firstLine.slice(0, 60).replace(/\s+\S*$/, '') + '…';
  }
  const { chapters, toc } = chaptersFromBlocks(blocks, title);
  return save({ title, author: '', chapters, toc, kind: 'text' }, source);
}

async function importHtml(html, { url, fallbackTitle, source }, ui) {
  ui.progress('Finding the article', 0.4);
  await loadScript('vendor/Readability.js');
  // Honour the page's own <base href> when resolving links, without letting the tag through.
  let baseHref = url || null;
  const baseTag = html.slice(0, 20000).match(/<base\b[^>]*href\s*=\s*["']([^"']+)["']/i);
  if (baseTag && url) { try { baseHref = new URL(baseTag[1], url).href; } catch { /* keep url */ } }
  const doc = new DOMParser().parseFromString(stripStyles(html), 'text/html'); // inert: scripts don't run
  // Make links absolute up front (a <base> tag is blocked by our own security policy, on purpose).
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href.startsWith('#')) { a.removeAttribute('href'); continue; }
    try { a.setAttribute('href', baseHref ? new URL(href, baseHref).href : href); } catch { a.removeAttribute('href'); }
  }
  // Make image addresses absolute too, picking up lazy-loaded sources, so they can be saved below.
  for (const img of doc.querySelectorAll('img')) {
    const src = bestImageSrc(img);
    if (!src) continue;
    try { img.setAttribute('src', baseHref ? new URL(src, baseHref).href : src); } catch { /* leave it */ }
    img.removeAttribute('srcset');
  }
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
  let host = '';
  try { host = url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { /* ignore */ }
  const author = /wikipedia\.org$/.test(host) ? 'Wikipedia' :
    (byline && byline.length <= 80 && byline !== byline.toUpperCase() ? byline : '') ||
    (article?.siteName || '').trim().slice(0, 80) || host;
  await embedImages(box.body, ui);
  const htmlStr = box.body.firstElementChild.innerHTML;

  const { chapters, toc } = splitHtmlByHeadings(htmlStr, title);
  return save({ title, author, chapters, toc, kind: url ? 'web' : 'html' }, source, url);
}

// ---------------------------------------------------------------- article images

function bestImageSrc(img) {
  const real = (v) => v && !/^data:/i.test(v) && !/(blank|spacer|pixel|placeholder)\.(gif|png)/i.test(v) ? v : null;
  const fromSet = (set) => {
    if (!set) return null;
    const c = set.split(',').map((p) => p.trim().split(/\s+/)).filter((p) => p[0]);
    const w = c.map(([u, d]) => ({ u, w: parseInt(d, 10) || 0 })).sort((a, b) => a.w - b.w);
    return (w.find((x) => x.w >= 700) || w[w.length - 1])?.u || null;
  };
  return real(img.getAttribute('data-src')) || real(img.getAttribute('data-lazy-src')) || real(img.getAttribute('data-original')) ||
    fromSet(img.getAttribute('data-srcset')) || fromSet(img.getAttribute('srcset')) || real(img.getAttribute('src'));
}

/**
 * Download an article's pictures once, at import, and store them inside the book, so nothing loads
 * from the internet while reading. Sites that block other apps from downloading their images
 * (no CORS) just lose those pictures; their alt text is kept.
 */
async function embedImages(root, ui) {
  const imgs = [...root.querySelectorAll('img')].filter((i) => /^https:\/\//i.test(i.getAttribute('src') || '')).slice(0, 60);
  if (!imgs.length) return;
  let done = 0;
  const one = async (img) => {
    checkAbort(ui.signal);
    const url = img.getAttribute('src');
    try {
      if (/\.svg(\?|$)/i.test(url)) return;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      ui.signal?.addEventListener('abort', () => ctl.abort(), { once: true });
      const res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal }).finally(() => clearTimeout(timer));
      if (!res.ok) return;
      const blob = await res.blob();
      if (!/^image\/(jpeg|png|webp|gif|avif)/.test(blob.type) || blob.size > 10 * 1024 * 1024) return;
      const bmp = await createImageBitmap(blob);
      if (bmp.width < 60 || bmp.height < 60) { bmp.close(); img.remove(); return; } // icons, tracking pixels
      const k = Math.min(1, 1200 / bmp.width);
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      const cx = c.getContext('2d');
      cx.fillStyle = '#fff';
      cx.fillRect(0, 0, c.width, c.height);
      cx.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      img.setAttribute('src', c.toDataURL('image/jpeg', 0.82));
      c.width = c.height = 0;
    } catch (e) {
      if (e?.name === 'AbortError' && ui.signal?.aborted) throw e;
    } finally {
      ui.progress(`Saving pictures (${++done} of ${imgs.length})`, 0.45 + (done / imgs.length) * 0.4);
    }
  };
  const queue = [...imgs];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await one(queue.shift()); }));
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

// ---------------------------------------------------------------- images (OCR)

export async function importImages(files, title, ui, source) {
  const { ocrImage, imageToCanvas } = await import('./ocr.js');
  const texts = [];
  const n = files.length;
  ui.progress('Loading text recognition (first time takes a moment)', 0.01);
  for (let i = 0; i < n; i++) {
    checkAbort(ui.signal);
    const canvas = await imageToCanvas(files[i]);
    const t = await ocrImage(canvas, {
      signal: ui.signal,
      progress: (f) => ui.progress(n > 1 ? `Reading photo ${i + 1} of ${n}` : 'Reading the photo', (i + f) / n * 0.95),
    });
    canvas.width = canvas.height = 0;
    texts.push(t);
  }
  const text = texts.join('\n\n').trim();
  if (text.replace(/\s/g, '').length < 10) {
    throw new Error('No readable text was found. Try a sharper, well-lit photo taken straight on.');
  }
  return importText(text, title || null, ui, source || (n > 1 ? `${n} photos` : 'Photo'), { markdown: false });
}

// ---------------------------------------------------------------- URLs

/** Rewrite common share links into direct-download links. */
export function normalizeUrl(input) {
  let s = (input || '').trim();
  const m = s.match(/https?:\/\/\S+/i);
  if (m) s = m[0];
  if (!/^[a-z]+:/i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('That doesn’t look like a web address.'); }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:') throw new Error('Only https:// links can be opened.');
  if (u.username || u.password) throw new Error('Links with embedded passwords are not allowed.');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(host) || host.endsWith('.local') || host.startsWith('[')) {
    throw new Error('Links to private network addresses are blocked.');
  }
  // GitHub file page → raw file
  if (host === 'github.com') {
    const g = u.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (g) return `https://raw.githubusercontent.com/${g[1]}/${g[2]}/${g[3]}`;
  }
  // Dropbox share → direct download
  if (/(^|\.)dropbox\.com$/.test(host)) { u.searchParams.set('dl', '1'); u.searchParams.delete('raw'); return u.href; }
  // Google Drive file → direct download
  if (host === 'drive.google.com') {
    const id = u.pathname.match(/\/file\/d\/([^/]+)/)?.[1] || u.searchParams.get('id');
    if (id) return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
  }
  // Wikipedia article → its open (CORS-enabled) content API
  if (/(^|\.)wikipedia\.org$/.test(host)) {
    const w = u.pathname.match(/^\/wiki\/([^?#]+)$/);
    if (w) return `https://${host}/api/rest_v1/page/html/${w[1]}`;
  }
  // arXiv abstract → PDF
  if (/(^|\.)arxiv\.org$/.test(host)) {
    const a = u.pathname.match(/^\/abs\/(.+)$/);
    if (a) return `https://arxiv.org/pdf/${a[1]}`;
  }
  return u.href;
}

export async function importUrl(input, ui) {
  const url = normalizeUrl(input);
  ui.progress(`Contacting ${new URL(url).hostname}`, 0.02);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45000);
  ui.signal?.addEventListener('abort', () => ctl.abort(), { once: true });
  let res;
  try {
    res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'follow', cache: 'no-store', signal: ctl.signal });
  } catch (e) {
    clearTimeout(timer);
    checkAbort(ui.signal);
    const err = new Error('That website doesn’t let other apps download its files directly (a browser security rule). Open the link in your browser, download or Share the file, then use “Open file” here — or on Android, share it straight to Folio.');
    err.cors = true;
    throw err;
  }
  if (!res.ok) { clearTimeout(timer); throw new Error(`The site answered “${res.status} ${res.statusText || ''}”. Check the link and try again.`); }
  const len = +res.headers.get('content-length') || 0;
  if (len > MAX_FETCH) { clearTimeout(timer); throw new Error('That file is larger than 200 MB, which is too big for a phone.'); }

  // Stream with a hard size cap and progress.
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (got > MAX_FETCH) throw new Error('That file is larger than 200 MB, which is too big for a phone.');
      chunks.push(value);
      ui.progress(`Downloading ${(got / 1048576).toFixed(1)} MB`, len ? Math.min(0.3, (got / len) * 0.3) : 0.1);
    }
  } finally { clearTimeout(timer); }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }

  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  let name = decodeURIComponent(new URL(res.url || url).pathname.split('/').pop() || '') || new URL(url).hostname;
  const cd = res.headers.get('content-disposition');
  const cdName = cd && (cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1] || cd.match(/filename="?([^";]+)"?/i)?.[1]);
  if (cdName) { try { name = decodeURIComponent(cdName); } catch { name = cdName; } }
  if (type.includes('html') && !sniff(buf.buffer)) {
    return importHtml(decodeText(buf.buffer), { url: res.url || url, fallbackTitle: stripExt(name), source: url }, ui);
  }
  return importBytes(buf.buffer, { name, type, source: url, url: res.url || url }, ui);
}

// ---------------------------------------------------------------- save

export async function save(book, source, url) {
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
    source: (url || source || '').slice(0, 500),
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
