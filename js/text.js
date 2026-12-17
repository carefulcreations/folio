// Turning plain text into structured blocks, and blocks into chapters.
import { escapeHtml } from './util.js';

const HEAD_RE = /^(?:(?:chapter|chap\.|part|book|section|prologue|epilogue|introduction|preface|foreword|afterword|appendix|interlude|conclusion|epigraph|acknowledg(?:e)?ments)\b[^\n]{0,80}|[IVXLC]{1,7}\.?|\d{1,3}\.)$/i;
const SCENE_RE = /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|#|~{3,}|•\s*•\s*•)$/;

/** Clean up raw text from files, PDFs and OCR. */
export function normalizeText(t) {
  return String(t)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/­/g, '') // soft hyphen
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n');
}

/** Join wrapped lines into one paragraph, mending words split by a line-end hyphen. */
export function joinLines(lines) {
  let out = '';
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) { out = line; continue; }
    if (/[A-Za-zÀ-ÿ]-$/.test(out) && /^[a-zà-ÿ]/.test(line)) out = out.slice(0, -1) + line;
    else out += ' ' + line;
  }
  return out.replace(/\s{2,}/g, ' ');
}

export function looksLikeMarkdown(t) {
  return (t.match(/^#{1,6}\s+\S/gm) || []).length >= 1 || /\*\*\S[^*]*\*\*/.test(t) || /^\s*[-*]\s+\S/m.test(t) && /^#{1,6}\s/m.test(t);
}

/** Plain text (optionally markdown-ish) → blocks: {type: h1|h2|h3|p|hr|li|quote|pre, text, md} */
export function textToBlocks(text, { markdown = looksLikeMarkdown(text) } = {}) {
  text = normalizeText(text);
  const blocks = [];
  const hasBlank = /\n[ \t]*\n/.test(text);
  const chunks = hasBlank ? text.split(/\n[ \t]*\n/) : text.split('\n');

  for (const chunk of chunks) {
    const lines = chunk.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;

    if (markdown && /^```/.test(lines[0].trim())) {
      blocks.push({ type: 'pre', text: lines.filter((l) => !/^```/.test(l.trim())).join('\n') });
      continue;
    }
    // Lines inside a chunk may themselves be headings / list items in markdown.
    if (markdown) {
      let para = [];
      const flush = () => { if (para.length) blocks.push({ type: 'p', text: joinLines(para), md: true }); para = []; };
      for (const l of lines) {
        const t = l.trim();
        let m;
        if ((m = t.match(/^(#{1,6})\s+(.*)$/))) { flush(); blocks.push({ type: 'h' + Math.min(3, m[1].length), text: m[2].replace(/\s#+$/, ''), md: true }); }
        else if ((m = t.match(/^(?:[-*+•]|\d{1,3}[.)])\s+(.*)$/))) { flush(); blocks.push({ type: 'li', text: m[1], md: true, ordered: /^\d/.test(t) }); }
        else if ((m = t.match(/^>\s?(.*)$/))) { flush(); blocks.push({ type: 'quote', text: m[1], md: true }); }
        else if (SCENE_RE.test(t)) { flush(); blocks.push({ type: 'hr' }); }
        else para.push(l);
      }
      flush();
      continue;
    }

    const single = lines.length === 1 ? lines[0].trim() : null;
    if (single && SCENE_RE.test(single)) { blocks.push({ type: 'hr' }); continue; }
    if (single && single.length <= 90 && HEAD_RE.test(single)) { blocks.push({ type: 'h2', text: single }); continue; }
    if (single && single.length >= 3 && single.length <= 60 && /[A-Z]{3}/.test(single) && single === single.toUpperCase() && !/[.,;]$/.test(single)) {
      blocks.push({ type: 'h3', text: single });
      continue;
    }
    // Merge "CHAPTER 1" + "The Title" style two-line headings.
    if (lines.length === 2 && HEAD_RE.test(lines[0].trim()) && lines[1].trim().length < 80) {
      blocks.push({ type: 'h2', text: lines[0].trim() + ': ' + lines[1].trim() });
      continue;
    }
    blocks.push({ type: 'p', text: hasBlank ? joinLines(lines) : lines[0].trim() });
  }
  // Merge consecutive "Chapter 1" / "A Title" heading pairs.
  for (let i = 0; i < blocks.length - 1; i++) {
    const a = blocks[i], b = blocks[i + 1];
    if (a.type === 'h2' && /^(chapter|part|book)\s+\S+$|^[IVXLC]+\.?$|^\d+\.$/i.test(a.text) && (b.type === 'h3' || (b.type === 'p' && b.text.length < 70 && !/[.!?]$/.test(b.text)))) {
      a.text = `${a.text}: ${b.text}`;
      blocks.splice(i + 1, 1);
    }
  }
  return blocks;
}

function inlineMd(s) {
  let x = escapeHtml(s);
  x = x.replace(/`([^`]+)`/g, '<code>$1</code>');
  x = x.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a || b}</strong>`);
  x = x.replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>');
  x = x.replace(/(^|[^_\w])_(?!\s)([^_]+?)_(?!\w)/g, '$1<em>$2</em>');
  x = x.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return x;
}

export function blockHtml(b) {
  const id = b.id ? ` id="${b.id}"` : '';
  const body = b.md ? inlineMd(b.text || '') : escapeHtml(b.text || '');
  switch (b.type) {
    case 'h1': case 'h2': case 'h3': return `<${b.type}${id}>${body}</${b.type}>`;
    case 'hr': return `<hr${id}>`;
    case 'img': return /^data:image\/(jpeg|png|webp);base64,/.test(b.src || '') ? `<figure${id}><img src="${b.src}" alt=""></figure>` : '';
    case 'quote': return `<blockquote${id}><p>${body}</p></blockquote>`;
    case 'pre': return `<pre${id}>${escapeHtml(b.text)}</pre>`;
    case 'li': return `<li${id}>${body}</li>`;
    case 'small': return `<p class="small"${id}>${body}</p>`;
    default: return `<p${id}>${body}</p>`;
  }
}

export function blocksHtml(blocks) {
  let out = '';
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'li') {
      const tag = b.ordered ? 'ol' : 'ul';
      out += `<${tag}>`;
      while (i < blocks.length && blocks[i].type === 'li') out += blockHtml(blocks[i++]);
      i--;
      out += `</${tag}>`;
    } else out += blockHtml(b);
  }
  return out;
}

const wc = (s) => (s ? (s.match(/\S+/g) || []).length : 0);

/**
 * Split blocks into chapters at headings (or at given split indices).
 * Returns { chapters: [{title, html}], toc: [{title, level, ch, anchor}] }.
 */
export function chaptersFromBlocks(blocks, fallbackTitle, opts = {}) {
  if (!opts.splits) blocks = blocks.filter((b) => b.type === 'hr' || b.type === 'img' || (b.text && b.text.trim()));
  blocks.forEach((b, i) => { if (/^h[123]$/.test(b.type) && !b.id) b.id = 'f-h' + i; });

  let splits = opts.splits; // [{index, title, level}]
  const wordsAll = blocks.reduce((n, b) => n + wc(b.text), 0);
  // Short documents read better as one chapter; their headings still appear in the contents.
  if (!splits && wordsAll < 2500) splits = [{ index: 0, title: fallbackTitle, level: 0 }];
  if (!splits) {
    const heads = (lvl) => blocks.map((b, i) => ({ b, i })).filter(({ b }) => lvl.includes(b.type));
    let chosen = heads(['h1', 'h2']);
    if (chosen.length < 2) chosen = heads(['h1', 'h2', 'h3']);
    if (chosen.length >= 2 && chosen.length <= 1500) {
      splits = chosen.map(({ b, i }) => ({ index: i, title: b.text, level: 0 }));
    } else splits = [];
  }

  const totalWords = blocks.reduce((n, b) => n + wc(b.text), 0);
  if (!splits.length) {
    // No structure: one chapter for short texts, otherwise ~4,500-word parts.
    if (totalWords <= 6000) splits = [{ index: 0, title: fallbackTitle, level: 0 }];
    else {
      splits = [];
      let words = 0, part = 1;
      blocks.forEach((b, i) => {
        if (i === 0 || (words >= 4500 && b.type !== 'li')) { splits.push({ index: i, title: `Part ${part++}`, level: 0 }); words = 0; }
        words += wc(b.text);
      });
    }
  }
  splits = splits.filter((s, k) => k === 0 || s.index > splits[k - 1].index).sort((a, b) => a.index - b.index);
  if (splits[0].index > 0) {
    const pre = blocks.slice(0, splits[0].index);
    if (pre.some((b) => b.text && b.text.trim())) splits.unshift({ index: 0, title: opts.frontTitle || 'Beginning', level: 0, noToc: !!opts.hideFront });
    else splits[0] = { ...splits[0], index: 0 };
  }
  // A heading with almost nothing under it (a title page, an author list) joins the next section,
  // whose heading then shows up as a nested contents entry. Outline-based splits are kept as-is.
  if (!opts.splits) {
    const wordsIn = (a, b) => blocks.slice(a, b).reduce((n, x) => n + wc(x.text), 0);
    for (let k = 0; k < splits.length - 1 && splits.length > 2;) {
      if (wordsIn(splits[k].index, splits[k + 1].index) < 60) splits.splice(k + 1, 1);
      else k++;
    }
  }

  const chapters = [];
  const toc = [];
  for (let k = 0; k < splits.length; k++) {
    const s = splits[k];
    const end = k + 1 < splits.length ? splits[k + 1].index : blocks.length;
    const part = blocks.slice(s.index, end);
    // Very long chapters are slow to lay out on phones: break them quietly.
    const pieces = [];
    let cur = [], words = 0;
    for (const b of part) {
      cur.push(b);
      words += wc(b.text);
      if (words > 9000 && b.type === 'p') { pieces.push(cur); cur = []; words = 0; }
    }
    if (cur.length) pieces.push(cur);
    pieces.forEach((pb, n) => {
      const ch = chapters.length;
      chapters.push({ title: n ? `${s.title} (continued)` : s.title, html: blocksHtml(pb) });
      if (n === 0 && !s.noToc) {
        const first = pb[0];
        toc.push({ title: s.title, level: s.level || 0, ch, anchor: null });
        // Subheadings become nested contents entries.
        for (const b of pb) if (b !== first && /^h[123]$/.test(b.type) && b.id && toc.length < 2000 && opts.subToc !== false) {
          toc.push({ title: b.text, level: (s.level || 0) + 1, ch, anchor: b.id, sub: true });
        }
      } else if (n > 0) {
        for (const b of pb) if (/^h[123]$/.test(b.type) && b.id && opts.subToc !== false) toc.push({ title: b.text, level: (s.level || 0) + 1, ch, anchor: b.id, sub: true });
      }
    });
  }
  // Too many sub-entries clutters the contents: keep them only when the list stays readable.
  const subs = toc.filter((t) => t.sub).length;
  const finalToc = subs > 400 ? toc.filter((t) => !t.sub) : toc;
  return { chapters, toc: finalToc.map(({ sub, ...t }) => t) };
}

/** Very small RTF → text converter (good enough for plain documents). */
export function rtfToText(rtf) {
  let depth = 0, skipDepth = -1;
  let out = '';
  for (let i = 0; i < rtf.length; i++) {
    const c = rtf[i];
    if (c === '{') { depth++; continue; }
    if (c === '}') { if (depth === skipDepth) skipDepth = -1; depth--; continue; }
    if (skipDepth !== -1) continue;
    if (c === '\\') {
      const m = rtf.slice(i + 1).match(/^([a-z]+)(-?\d+)? ?|^'([0-9a-f]{2})|^([\\{}])|^\*/i);
      if (!m) continue;
      i += m[0].length;
      if (m[0] === '*') { skipDepth = depth; continue; }
      if (m[3]) out += String.fromCharCode(parseInt(m[3], 16));
      else if (m[4]) out += m[4];
      else if (m[1]) {
        const w = m[1];
        if (['par', 'line'].includes(w)) out += '\n';
        else if (w === 'tab') out += '\t';
        else if (w === 'u' && m[2]) { out += String.fromCharCode((+m[2] + 65536) % 65536); if (rtf[i + 1] === '?') i++; }
        else if (['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer'].includes(w)) skipDepth = depth;
      }
      continue;
    }
    if (c === '\n' || c === '\r') continue;
    out += c;
  }
  return out.replace(/\n(?=\S)/g, '\n\n');
}
