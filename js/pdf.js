// PDF → reflowable book. Rebuilds lines and paragraphs from positioned text,
// strips running headers/footers and page numbers, finds chapters from the PDF outline
// or from heading sizes, and falls back to OCR for scanned PDFs.
import { checkAbort, tick } from './util.js';
import { joinLines, chaptersFromBlocks, textToBlocks } from './text.js';
import { ocrImage } from './ocr.js';

let libP;
function lib() {
  if (!libP) {
    libP = import('../vendor/pdfjs/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return m;
    });
    libP.catch(() => { libP = null; });
  }
  return libP;
}

const base = (p) => new URL(p, document.baseURI).href;

export async function importPdf(data, { name, signal, progress, confirm }) {
  const pdfjs = await lib();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: base('vendor/pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: base('vendor/pdfjs/standard_fonts/'),
    wasmUrl: base('vendor/pdfjs/wasm/'),
    isEvalSupported: false,
    enableXfa: false,
    stopAtErrors: false,
  });
  signal?.addEventListener('abort', () => task.destroy(), { once: true });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (e?.name === 'PasswordException') throw new Error('This PDF is password-protected. Remove the password and try again.');
    throw new Error('This file could not be opened as a PDF. It may be damaged.');
  }

  try {
    const meta = await doc.getMetadata().catch(() => ({}));
    const info = meta?.info || {};
    let title = cleanTitle(info.Title) || name || 'Untitled PDF';
    const author = (info.Author || '').trim().slice(0, 200);
    const n = doc.numPages;

    // ---- 1. Text extraction
    const pages = [];
    let chars = 0;
    for (let i = 1; i <= n; i++) {
      checkAbort(signal);
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const lines = toLines(tc.items);
      chars += lines.reduce((s, l) => s + l.text.length, 0);
      pages.push({ n: i, lines, h: vp.height, w: vp.width });
      page.cleanup();
      progress(`Reading page ${i} of ${n}`, (i / n) * 0.7);
      if (i % 10 === 0) await tick();
    }

    const cover = await renderCover(doc).catch(() => null);

    // ---- 2. Scanned PDF? Offer OCR.
    if (chars < 40 * n) {
      const ok = await confirm(
        'This PDF is made of images',
        `It looks like a scan, so there is no text to reflow. Folio can read the ${n} page${n > 1 ? 's' : ''} with on-device text recognition. This takes roughly ${Math.max(1, Math.round(n * 0.12))} minute${n > 8 ? 's' : ''} and uses battery.`,
        'Recognise text'
      );
      if (!ok) throw new Error('Import cancelled.');
      const texts = [];
      for (let i = 1; i <= n; i++) {
        checkAbort(signal);
        const page = await doc.getPage(i);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = Math.min(3, 2200 / Math.max(vp1.width, vp1.height));
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        await page.render({ canvasContext: ctx, canvas, viewport: vp, background: '#ffffff' }).promise;
        page.cleanup();
        const t = await ocrImage(canvas, {
          signal,
          progress: (f) => progress(`Recognising page ${i} of ${n}`, (i - 1 + f) / n),
        });
        texts.push(t);
        canvas.width = canvas.height = 0;
      }
      const blocks = textToBlocks(texts.join('\n\n'), { markdown: false });
      const { chapters, toc } = chaptersFromBlocks(blocks, title);
      return { title, author, chapters, toc, cover, kind: 'pdf' };
    }

    // ---- 3. Clean pages and build paragraphs
    progress('Rebuilding paragraphs', 0.75);
    removeRunningHeads(pages);
    const blocks = buildBlocks(pages);

    // ---- 4. Chapters
    progress('Finding chapters', 0.85);
    const outline = await readOutline(doc).catch(() => []);
    let result = null;
    if (outline.length >= 2) result = chaptersFromOutline(blocks, outline, title);
    if (!result) result = chaptersFromBlocks(blocks, title);

    if ((!info.Title || /untitled|microsoft word|\.docx?$/i.test(title)) && blocks[0]) {
      const h = blocks.find((b) => /^h[12]$/.test(b.type));
      if (h && h.text.length < 120) title = h.text;
    }
    return { title, author, chapters: result.chapters, toc: result.toc, cover, kind: 'pdf' };
  } finally {
    task.destroy().catch(() => {});
  }
}

function cleanTitle(t) {
  t = (t || '').trim();
  if (!t || t.length > 200 || /^(untitled|document\d*|microsoft word.*)$/i.test(t)) return '';
  return t;
}

async function renderCover(doc) {
  const page = await doc.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = 360 / vp1.width;
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width);
  c.height = Math.round(vp.height);
  await page.render({ canvasContext: c.getContext('2d'), canvas: c, viewport: vp, background: '#ffffff' }).promise;
  page.cleanup();
  const url = c.toDataURL('image/jpeg', 0.72);
  c.width = c.height = 0;
  return url;
}

// ---------- line reconstruction
function toLines(items) {
  const lines = [];
  let cur = null;
  const push = () => { if (cur && cur.text.trim()) { cur.text = cur.text.replace(/\s+/g, ' ').trim(); lines.push(cur); } cur = null; };
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const [a, b, c, d, x, y] = it.transform;
    if (Math.abs(b) > Math.abs(a) * 0.3 && Math.abs(a) + Math.abs(b) > 0) continue; // rotated text (watermarks, margins)
    const fs = Math.hypot(c, d) || it.height || 10;
    const str = it.str;
    if (!str) { if (it.hasEOL && cur) cur.eol = true; continue; }
    const sameLine = cur && !cur.eol && Math.abs(y - cur.y) <= fs * 0.5 && x >= cur.xEnd - fs * 1.5;
    if (sameLine) {
      const gap = x - cur.xEnd;
      if (gap > fs * 0.15 && !/\s$/.test(cur.text) && !/^\s/.test(str)) cur.text += ' ';
      cur.text += str;
      cur.xEnd = Math.max(cur.xEnd, x + it.width);
    } else {
      push();
      cur = { text: str, x, y, xEnd: x + it.width, fs, fsW: {}, eol: false };
    }
    const k = Math.round(fs * 2) / 2;
    cur.fsW[k] = (cur.fsW[k] || 0) + str.length;
    if (it.hasEOL) cur.eol = true;
  }
  push();
  for (const l of lines) {
    let best = 0;
    for (const [k, v] of Object.entries(l.fsW)) if (v > best) { best = v; l.fs = +k; }
    delete l.fsW;
  }
  return lines;
}

const PAGE_NUM_RE = /^(?:page\s*)?[-–—]?\s*(?:\d{1,4}|[ivxlcdm]{1,7})\s*[-–—]?(?:\s*(?:of|\/)\s*\d{1,4})?$/i;

function removeRunningHeads(pages) {
  if (pages.length < 3) {
    for (const p of pages) p.lines = p.lines.filter((l) => !PAGE_NUM_RE.test(l.text));
    return;
  }
  const norm = (t) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const counts = new Map();
  const edge = (p) => {
    const sorted = [...p.lines].sort((a, b) => b.y - a.y);
    return [...sorted.slice(0, 2), ...sorted.slice(-2)];
  };
  for (const p of pages) {
    const seen = new Set();
    for (const l of edge(p)) {
      const k = norm(l.text);
      if (seen.has(k)) continue;
      seen.add(k);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  const limit = Math.max(3, pages.length * 0.25);
  for (const p of pages) {
    const edges = new Set(edge(p));
    p.lines = p.lines.filter((l) => {
      if (!edges.has(l)) return true;
      if (PAGE_NUM_RE.test(l.text)) return false;
      return (counts.get(norm(l.text)) || 0) < limit;
    });
  }
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function buildBlocks(pages) {
  // Body font size = the size with the most characters.
  const fsCount = {};
  for (const p of pages) for (const l of p.lines) fsCount[l.fs] = (fsCount[l.fs] || 0) + l.text.length;
  const bodyFs = +Object.entries(fsCount).sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
  const isBody = (l) => Math.abs(l.fs - bodyFs) <= bodyFs * 0.08;

  const gaps = [], widths = [], xs = [];
  for (const p of pages) {
    for (let i = 0; i < p.lines.length; i++) {
      const l = p.lines[i];
      if (!isBody(l)) continue;
      widths.push(l.xEnd - l.x);
      xs.push(Math.round(l.x));
      const prev = p.lines[i - 1];
      if (prev && isBody(prev)) {
        const dy = prev.y - l.y;
        if (dy > 0 && dy < bodyFs * 3) gaps.push(dy);
      }
    }
  }
  const lead = median(gaps) || bodyFs * 1.2;
  const fullW = median(widths.filter((w) => w > 0)) || 400;
  const leftX = median(xs) || 0;

  const blocks = [];
  let para = null; // {lines: [], page}
  let prev = null;
  const flush = () => {
    if (para) {
      const text = joinLines(para.lines);
      if (text) blocks.push({ type: para.small ? 'small' : 'p', text, page: para.page });
    }
    para = null;
  };

  for (const p of pages) {
    let firstOnPage = true;
    for (const l of p.lines) {
      const t = l.text;
      const heading = l.fs >= bodyFs * 1.18 && t.length < 160 && /[\p{L}\p{N}]/u.test(t);
      if (heading) {
        flush();
        const level = l.fs >= bodyFs * 1.55 ? 'h2' : 'h3';
        const last = blocks[blocks.length - 1];
        if (last && last.type === level && last.page === p.n && prev && Math.abs(prev.fs - l.fs) < 0.6 && prev.y - l.y < l.fs * 2.2 && last.text.length < 160) {
          last.text += ' ' + t;
        } else {
          blocks.push({ type: level, text: t, page: p.n, firstOnPage });
        }
        prev = l;
        firstOnPage = false;
        continue;
      }
      // Stray footnote markers (*, †, ¹) on their own line belong to the text around them.
      if (para && t.length <= 3 && !/[\p{L}\p{N}]/u.test(t)) { para.lines[para.lines.length - 1] += t; continue; }
      let newPara = !para;
      if (para && !newPara) {
        if (firstOnPage) {
          // Continue across a page break only if the sentence clearly runs on.
          const lastText = para.lines[para.lines.length - 1].trim();
          newPara = /[.!?:"”’)\]]$/.test(lastText) || !/^[a-zà-ÿ(,;]/.test(t);
        } else {
          const dy = prev.y - l.y;
          const indent = l.x - leftX;
          const prevShort = prev.xEnd - prev.x < fullW * 0.72;
          newPara =
            dy > lead * 1.45 ||
            dy < -lead * 0.5 && /[.!?:"”]$/.test(prev.text) ||
            (indent > bodyFs * 0.9 && indent < fullW * 0.35 && Math.abs(prev.x - leftX) < bodyFs * 0.5) ||
            (prevShort && /[.!?:"”’]$/.test(prev.text)) ||
            /^[•◦▪●■–-]\s/.test(t) ||
            (para.small !== (l.fs < bodyFs * 0.86));
        }
      }
      if (newPara) {
        flush();
        para = { lines: [], page: p.n, small: l.fs < bodyFs * 0.86 };
        if (firstOnPage) para.firstOnPage = true;
      }
      para.lines.push(t);
      prev = l;
      firstOnPage = false;
    }
  }
  flush();
  // Anchor the first block of every page so outline links and page jumps resolve.
  const seen = new Set();
  for (const b of blocks) if (!seen.has(b.page)) { seen.add(b.page); b.id = 'f-p' + b.page; }
  return blocks;
}

async function readOutline(doc) {
  const outline = await doc.getOutline();
  if (!outline?.length) return [];
  const out = [];
  async function walk(items, level) {
    for (const it of items) {
      if (out.length > 3000) return;
      let page = null;
      try {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await doc.getDestination(dest);
        if (Array.isArray(dest) && dest[0] != null) {
          const ref = dest[0];
          page = typeof ref === 'object' ? (await doc.getPageIndex(ref)) + 1 : Number.isInteger(ref) ? ref + 1 : null;
        }
      } catch { /* broken link */ }
      const title = (it.title || '').replace(/\s+/g, ' ').trim();
      if (page && title) out.push({ title, level, page });
      if (level < 2 && it.items?.length) await walk(it.items, level + 1);
    }
  }
  await walk(outline, 0);
  return out;
}

const simplify = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function chaptersFromOutline(blocks, outline, title) {
  if (!blocks.length) return null;
  // Pick the split level: top level if it has 3+ entries, else include the next level.
  const top = outline.filter((o) => o.level === 0);
  const splitLevel = top.length >= 3 ? 0 : 1;

  // Resolve every outline entry to a block index (matching heading on that page, else page start).
  const firstIdxOfPage = new Map();
  blocks.forEach((b, i) => { if (!firstIdxOfPage.has(b.page)) firstIdxOfPage.set(b.page, i); });
  const pageStart = (pg) => {
    for (let q = pg; q < pg + 5; q++) if (firstIdxOfPage.has(q)) return firstIdxOfPage.get(q);
    return null;
  };
  const resolved = [];
  for (const o of outline) {
    let idx = null;
    const st = simplify(o.title);
    for (let i = pageStart(o.page) ?? blocks.length; i < blocks.length && blocks[i].page <= o.page + 1; i++) {
      const b = blocks[i];
      if (!/^h[123]$/.test(b.type) && b.text.length > 140) continue;
      const sb = simplify(b.text);
      if (sb && st && (sb === st || (sb.length > 3 && st.includes(sb)) || (st.length > 3 && sb.includes(st)))) { idx = i; break; }
    }
    if (idx == null) idx = pageStart(o.page);
    if (idx == null) continue;
    if (!blocks[idx].id) blocks[idx].id = 'f-o' + idx;
    resolved.push({ ...o, index: idx });
  }
  if (resolved.length < 2) return null;

  const splits = [];
  for (const r of resolved) {
    if (r.level > splitLevel) continue;
    if (splits.length && r.index <= splits[splits.length - 1].index) continue;
    splits.push({ index: r.index, title: r.title, level: 0 });
  }
  if (!splits.length) return null;
  const res = chaptersFromBlocks(blocks, title, { splits, subToc: false, frontTitle: 'Front matter' });

  // Build contents from the full outline, pointing at (chapter, anchor).
  const chStart = []; // block index where each chapter begins
  {
    let k = 0;
    const sorted = [...splits];
    if (sorted[0].index > 0) sorted.unshift({ index: 0 });
    for (const s of sorted) chStart[k++] = s.index;
  }
  const chapterOf = (idx) => {
    let c = 0;
    for (let i = 0; i < chStart.length; i++) if (chStart[i] <= idx) c = i;
    return c;
  };
  // chaptersFromBlocks may split long chapters into "(continued)" pieces; map by anchor instead.
  const anchorCh = new Map();
  res.chapters.forEach((c, i) => {
    for (const m of c.html.matchAll(/id="(f-[^"]+)"/g)) anchorCh.set(m[1], i);
  });
  const toc = [];
  if (res.toc[0] && res.toc[0].title === 'Front matter') toc.push(res.toc[0]);
  for (const r of resolved) {
    const anchor = blocks[r.index].id;
    const ch = anchorCh.get(anchor) ?? chapterOf(r.index);
    toc.push({ title: r.title, level: Math.min(r.level, 2), ch, anchor });
  }
  return { chapters: res.chapters, toc };
}
