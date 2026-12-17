// The paginated reader: CSS-column pagination, character-offset positions (stable across
// font and screen changes), bookmarks, highlights & notes, contents, search, and progress.
import { $, $$, h, icon, uid, debounce, fmtMinutes, fmtDate, toast, isIOS } from './util.js';
import { sanitizeHtml, htmlStats } from './sanitize.js';
import { getBook, getContent, putBook } from './db.js';
import { settings, THEMES, FONTS, LH, MARGIN, applyTheme } from './settings.js';
import { openSheet, closeSheet, sheetOpen, confirmDialog, inputDialog } from './sheets.js';

const CHARS_PER_WORD = 5.7;
const CHARS_PER_LOC = 150;

const S = {
  book: null,
  chapters: null, // [{html}]
  chStart: [],    // global char offset where each chapter starts
  ch: 0,
  page: 0,
  pageCount: 1,
  vw: 0,
  nodes: [],
  starts: [],
  total: 0,
  startCache: new Map(),
  open: false,
  chromeOn: false,
  lastTurn: 0,
  wakeLock: null,
  plain: new Map(),
  rendering: Promise.resolve(),
  onClose: null,
};

const el = {};
const range = document.createRange();

// ------------------------------------------------------------------ open / close

export async function openReader(id, { onClose } = {}) {
  const [book, content] = await Promise.all([getBook(id), getContent(id)]);
  if (!book || !content) { toast('That book could not be found.'); return; }
  S.book = book;
  S.chapters = content.chapters;
  S.chStart = [];
  let acc = 0;
  for (const c of book.chapters) { S.chStart.push(acc); acc += c.chars; }
  S.plain.clear();
  S.onClose = onClose;
  S.open = true;

  book.lastOpened = Date.now();
  putBook(book);

  $('#library').hidden = true;
  $('#reader').hidden = false;
  el.title.textContent = book.title;
  history.pushState({ view: 'reader' }, '');
  setChrome(false);
  applyLayoutVars();
  const p = book.progress || { ch: 0, off: 0 };
  await renderChapter(Math.min(p.ch || 0, S.chapters.length - 1), { off: p.off || 0 });
  updateWake();
}

export async function closeReader(fromHistory = false) {
  if (!S.open) return;
  saveProgress.flush();
  ttsStop();
  S.open = false;
  releaseWake();
  hideSelBar();
  el.page.replaceChildren();
  $('#reader').hidden = true;
  $('#library').hidden = false;
  if (!fromHistory && history.state?.view === 'reader') history.back();
  S.onClose?.();
}

export const readerOpen = () => S.open;

// ------------------------------------------------------------------ layout

function applyLayoutVars() {
  const font = FONTS.find((f) => f.id === settings.font) || FONTS[0];
  const st = el.page.style;
  st.fontFamily = font.stack;
  st.fontSize = settings.size + 'px';
  st.lineHeight = String(LH[settings.lh] || 1.55);
  st.textAlign = settings.align === 'justify' ? 'justify' : 'left';
  el.page.classList.toggle('justify', settings.align === 'justify');
  el.page.classList.toggle('spaced', S.book && /^(web|html)$/.test(S.book.kind));
  el.root.classList.toggle('no-anim', settings.anim !== 'slide');
  measure();
}

function measure() {
  const vp = el.viewport.getBoundingClientRect();
  const vw = Math.round(vp.width);
  const vh = Math.round(vp.height);
  const m = Math.max(MARGIN[settings.margin] || 24, vw > 700 ? 48 : 0);
  const cols = vw >= 900 && vw > vh ? 2 : 1;
  const gap = m * 2;
  const colW = (vw - 2 * m - (cols - 1) * gap) / cols;
  const st = el.page.style;
  st.width = vw + 'px';
  st.height = vh + 'px';
  st.paddingLeft = st.paddingRight = m + 'px';
  st.columnWidth = colW + 'px';
  st.columnGap = gap + 'px';
  st.setProperty('--colh', vh + 'px');
  S.vw = vw;
}

function indexText() {
  S.nodes = [];
  S.starts = [];
  let t = 0;
  const w = document.createTreeWalker(el.page, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { S.nodes.push(n); S.starts.push(t); t += n.data.length; }
  S.total = t;
  S.startCache.clear();
}

function nodeIndexAt(off) {
  let lo = 0, hi = S.nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (S.starts[mid] <= off) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Left edge (viewport px) of the character at offset, skipping invisible whitespace. */
function xAt(off) {
  if (!S.nodes.length) return null;
  off = Math.max(0, Math.min(off, S.total - 1));
  let i = nodeIndexAt(off);
  let k = off - S.starts[i];
  for (let tries = 0; tries < 80 && i < S.nodes.length; tries++) {
    const n = S.nodes[i];
    if (k < n.data.length) {
      range.setStart(n, k);
      range.setEnd(n, k + 1);
      const rects = range.getClientRects();
      for (const r of rects) if (r.width > 0 || r.height > 0) return r.left + 1;
      // Collapsed whitespace: try the next non-space character in this node.
      const next = n.data.slice(k + 1).search(/\S/);
      if (next >= 0) { k = k + 1 + next; continue; }
    }
    i++;
    k = 0;
  }
  return null;
}

function pageFromX(x) {
  if (x == null) return S.pageCount - 1;
  const origin = el.page.getBoundingClientRect().left;
  return Math.max(0, Math.min(S.pageCount - 1, Math.floor((x - origin) / S.vw)));
}

const pageOfOffset = (off) => pageFromX(xAt(off));

/** First character offset shown on page p. */
function pageStart(p) {
  if (p <= 0 || !S.total) return 0;
  if (S.startCache.has(p)) return S.startCache.get(p);
  let lo = 0, hi = S.total;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pageOfOffset(mid) >= p) hi = mid; else lo = mid + 1;
  }
  S.startCache.set(p, lo);
  return lo;
}

function countPages() {
  const end = el.page.querySelector('.r-end');
  const r = end.getBoundingClientRect();
  const origin = el.page.getBoundingClientRect().left;
  S.pageCount = 1e9;
  S.pageCount = Math.max(1, Math.floor((r.left - origin) / S.vw) + 1);
}

// ------------------------------------------------------------------ rendering

function chapterHtml(ch) {
  return sanitizeHtml(S.chapters[ch]?.html || '');
}

/** target: {off} | {anchor} | {end:true} ; flash: {start,end} */
function renderChapter(ch, target = {}, flash = null) {
  S.rendering = S.rendering.then(() => doRender(ch, target, flash)).catch((e) => console.error(e));
  return S.rendering;
}

async function doRender(ch, target, flash) {
  S.ch = ch;
  el.page.classList.add('no-trans');
  const tpl = document.createElement('template');
  tpl.innerHTML = chapterHtml(ch);
  el.page.replaceChildren(tpl.content, h('span', { class: 'r-end' }));
  el.page.lang = 'en';
  indexText();
  applyHighlights();
  if (flash) wrapRange(flash.start, flash.end, 'flash', {});
  indexText();
  measure();
  // Wait for images so pagination is right.
  const imgs = [...el.page.querySelectorAll('img')];
  if (imgs.length) await Promise.all(imgs.map((i) => (i.complete ? null : i.decode().catch(() => {}))));
  await document.fonts?.ready;
  countPages();

  let page = 0;
  if (target.end) page = S.pageCount - 1;
  else if (target.anchor) {
    const a = el.page.querySelector('#' + CSS.escape(target.anchor));
    if (a) page = pageOfOffset(offsetOfPoint(a, 0));
  } else if (target.off) page = pageOfOffset(target.off);
  setPage(page, false);
  requestAnimationFrame(() => el.page.classList.remove('no-trans'));
}

async function relayout() {
  if (!S.open) return;
  const off = pageStart(S.page);
  el.page.classList.add('no-trans');
  measure();
  S.startCache.clear();
  countPages();
  setPage(pageOfOffset(off), false);
  requestAnimationFrame(() => el.page.classList.remove('no-trans'));
}

function setPage(p, animate = true) {
  S.page = Math.max(0, Math.min(p, S.pageCount - 1));
  if (!animate) el.page.classList.add('no-trans');
  el.page.style.transform = `translate3d(${-S.page * S.vw}px,0,0)`;
  if (!animate) requestAnimationFrame(() => el.page.classList.remove('no-trans'));
  updateStatus();
  saveProgress();
  if (T.on && !T.turning && S.page !== T.page) { T.page = S.page; ttsUserTurned(); }
  T.page = S.page;
}

// ------------------------------------------------------------------ navigation

function globalOff() { return (S.chStart[S.ch] || 0) + pageStart(S.page); }

async function next() {
  hideSelBar();
  trackSpeed();
  if (S.page < S.pageCount - 1) setPage(S.page + 1);
  else if (S.ch < S.chapters.length - 1) await renderChapter(S.ch + 1, {});
  else { toast('You’ve reached the end'); bump(1); }
}

async function prev() {
  hideSelBar();
  S.lastTurn = 0;
  if (S.page > 0) setPage(S.page - 1);
  else if (S.ch > 0) await renderChapter(S.ch - 1, { end: true });
  else bump(-1);
}

function bump(dir) {
  el.page.animate([{ translate: '0' }, { translate: `${-dir * 14}px` }, { translate: '0' }], { duration: 260, easing: 'ease-out' });
}

/** Jump to a position. */
export async function goTo({ ch, off = 0, anchor = null, flash = null }) {
  setChrome(false);
  await renderChapter(ch, anchor ? { anchor } : { off }, flash);
}

function goToGlobal(g) {
  let ch = 0;
  for (let i = 0; i < S.chStart.length; i++) if (S.chStart[i] <= g) ch = i;
  return goTo({ ch, off: g - S.chStart[ch] });
}

// ------------------------------------------------------------------ progress & status

const saveProgress = debounce(() => {
  if (!S.book || !S.open) return;
  const off = pageStart(S.page);
  const g = (S.chStart[S.ch] || 0) + off;
  S.book.progress = { ch: S.ch, off, pct: S.book.totalChars ? g / S.book.totalChars : 0, at: Date.now() };
  S.book.lastOpened = Date.now();
  putBook(S.book).catch(() => {});
}, 500);

function trackSpeed() {
  const now = Date.now();
  if (S.lastTurn) {
    const dt = (now - S.lastTurn) / 1000;
    if (dt > 4 && dt < 240) {
      const chars = pageStart(S.page + 1) - pageStart(S.page);
      if (chars > 200) {
        const wpm = (chars / CHARS_PER_WORD) / (dt / 60);
        if (wpm > 60 && wpm < 1200) settings.wpm = Math.round(settings.wpm * 0.88 + wpm * 0.12);
      }
    }
  }
  S.lastTurn = now;
}

const STATUS_MODES = ['chapter-time', 'book-time', 'page', 'location', 'none'];

function updateStatus() {
  if (!S.book) return;
  const off = pageStart(S.page);
  const g = (S.chStart[S.ch] || 0) + off;
  const total = S.book.totalChars || 1;
  const pct = Math.min(100, Math.round((g / total) * 100));
  const chChars = S.book.chapters[S.ch]?.chars || 0;
  const wpm = settings.wpm || 230;
  const minsCh = (chChars - off) / CHARS_PER_WORD / wpm;
  const minsBook = (total - g) / CHARS_PER_WORD / wpm;
  let left = '';
  switch (settings.status) {
    case 'chapter-time': left = S.page >= S.pageCount - 1 && S.ch < S.chapters.length - 1 ? 'Last page in chapter' : `${fmtMinutes(minsCh)} left in chapter`; break;
    case 'book-time': left = `${fmtMinutes(minsBook)} left in book`; break;
    case 'page': left = `Page ${S.page + 1} of ${S.pageCount} in chapter`; break;
    case 'location': left = `Location ${Math.floor(g / CHARS_PER_LOC) + 1} of ${Math.floor(total / CHARS_PER_LOC) + 1}`; break;
    default: left = '';
  }
  el.statusL.textContent = left;
  el.statusR.textContent = `${pct}%`;
  el.chapter.textContent = currentTocEntry()?.title || S.book.chapters[S.ch]?.title || '';
  el.loc.textContent = `Location ${Math.floor(g / CHARS_PER_LOC) + 1} of ${Math.floor(total / CHARS_PER_LOC) + 1} · ${pct}%`;
  if (document.activeElement !== el.slider) el.slider.value = String(Math.round((g / total) * 1000));
  updateRibbon();
}

function currentTocEntry() {
  const toc = S.book.toc || [];
  let best = null;
  for (const t of toc) {
    if (t.ch < S.ch) best = t;
    else if (t.ch === S.ch) { if (!t.anchor || anchorOffset(t.anchor) <= pageStart(S.page + 1) - 1) best = t; }
    else break;
  }
  return best;
}

function anchorOffset(anchor) {
  const a = el.page.querySelector('#' + CSS.escape(anchor));
  return a ? offsetOfPoint(a, 0) : 0;
}

// ------------------------------------------------------------------ chrome

function setChrome(on) {
  S.chromeOn = on;
  el.root.classList.toggle('chrome-on', on);
}

// ------------------------------------------------------------------ bookmarks

function pageRange() {
  const a = pageStart(S.page);
  const b = S.page >= S.pageCount - 1 ? S.total + 1 : pageStart(S.page + 1);
  return [a, b];
}

function bookmarkHere() {
  const [a, b] = pageRange();
  return (S.book.bookmarks || []).find((m) => m.ch === S.ch && m.off >= a && m.off < b);
}

function updateRibbon() {
  const on = !!bookmarkHere();
  el.ribbon.classList.toggle('on', on);
  el.bmBtn.classList.toggle('active', on);
  el.bmBtn.setAttribute('aria-pressed', String(on));
}

function toggleBookmark() {
  const ex = bookmarkHere();
  if (ex) {
    S.book.bookmarks = S.book.bookmarks.filter((m) => m !== ex);
    toast('Bookmark removed');
  } else {
    const off = pageStart(S.page);
    S.book.bookmarks = [...(S.book.bookmarks || []), { id: uid(), ch: S.ch, off, created: Date.now(), snippet: snippetAt(S.ch, off) }];
    toast('Page bookmarked');
  }
  updateRibbon();
  putBook(S.book);
}

function plainText(ch) {
  if (!S.plain.has(ch)) S.plain.set(ch, htmlStats(chapterHtml(ch)).text);
  return S.plain.get(ch);
}

function snippetAt(ch, off, len = 110) {
  const t = plainText(ch).slice(off, off + len * 2).replace(/\s+/g, ' ').trim();
  return t.length > len ? t.slice(0, len).replace(/\s+\S*$/, '') + '…' : t;
}

// ------------------------------------------------------------------ highlights

function offsetOfPoint(node, offset) {
  const r = document.createRange();
  r.setStart(el.page, 0);
  try { r.setEnd(node, offset); } catch { return 0; }
  return r.toString().length;
}

function wrapRange(start, end, cls, data) {
  for (let i = 0; i < S.nodes.length; i++) {
    const s = S.starts[i];
    let node = S.nodes[i];
    const e = s + node.data.length;
    if (e <= start) continue;
    if (s >= end) break;
    if (!/\S/.test(node.data)) continue;
    const a = Math.max(start, s) - s;
    const b = Math.min(end, e) - s;
    if (b <= a) continue;
    if (a > 0) node = node.splitText(a);
    if (b - a < node.data.length) node.splitText(b - a);
    const m = document.createElement('mark');
    m.className = cls;
    for (const [k, v] of Object.entries(data)) m.dataset[k] = v;
    node.parentNode.insertBefore(m, node);
    m.append(node);
  }
}

function applyHighlights() {
  const hls = (S.book.highlights || []).filter((x) => x.ch === S.ch).sort((a, b) => b.start - a.start);
  for (const x of hls) {
    wrapRange(x.start, x.end, `hl c-${x.color}${x.note ? ' has-note' : ''}`, { hl: x.id });
    indexText();
  }
}

function selectionInPage() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.page.contains(r.commonAncestorContainer)) return null;
  const start = offsetOfPoint(r.startContainer, r.startOffset);
  const end = offsetOfPoint(r.endContainer, r.endOffset);
  if (end - start < 1) return null;
  return { start, end, text: sel.toString() };
}

// The bar works on either a fresh text selection or an existing highlight that was tapped.
// Phones can clear the selection as soon as a bar button is touched, so the last selection is kept.
let lastSel = null;   // { start, end, text, ch }
let activeHl = null;  // id of the tapped highlight

function showSelBar(hlId = null) {
  activeHl = hlId;
  el.selBar.querySelector('[data-sel="remove"]').hidden = !hlId;
  el.selBar.querySelector('[data-sel="search"]').hidden = !!hlId;
  for (const sw of el.selBar.querySelectorAll('[data-hl]')) {
    const cur = hlId && (S.book.highlights || []).find((x) => x.id === hlId)?.color === sw.dataset.hl;
    sw.classList.toggle('on', !!cur);
  }
  markActive(hlId);
  el.selBar.hidden = false;
  setChrome(false);
}
function hideSelBar() {
  el.selBar.hidden = true;
  if (activeHl) markActive(null);
  activeHl = null;
}
function markActive(id) {
  for (const m of el.page.querySelectorAll('mark.hl.active')) m.classList.remove('active');
  if (id) for (const m of el.page.querySelectorAll(`mark.hl[data-hl="${CSS.escape(id)}"]`)) m.classList.add('active');
}
function currentSel() {
  const live = selectionInPage();
  if (live) return { ...live, ch: S.ch };
  return lastSel && lastSel.ch === S.ch ? lastSel : null;
}
function clearSel() {
  lastSel = null;
  getSelection().removeAllRanges();
  hideSelBar();
}

async function recolorHighlight(id, color) {
  const hl = (S.book.highlights || []).find((x) => x.id === id);
  if (!hl) return;
  hl.color = color;
  hideSelBar();
  await putBook(S.book);
  for (const m of el.page.querySelectorAll(`mark.hl[data-hl="${CSS.escape(id)}"]`)) m.className = `hl c-${color}${hl.note ? ' has-note' : ''}`;
}

async function removeHighlight(id) {
  const keepOff = pageStart(S.page);
  S.book.highlights = (S.book.highlights || []).filter((x) => x.id !== id);
  hideSelBar();
  await putBook(S.book);
  await renderChapter(S.ch, { off: keepOff });
  toast('Highlight removed');
}

async function addHighlight(color, withNote = false) {
  const s = currentSel();
  if (!s) return;
  clearSel();
  let { start, end } = s;
  const keepOff = pageStart(S.page);
  const all = S.book.highlights || [];
  const overlapping = all.filter((x) => x.ch === S.ch && x.start < end && x.end > start);
  for (const o of overlapping) { start = Math.min(start, o.start); end = Math.max(end, o.end); }
  const text = plainText(S.ch).slice(start, end).replace(/\s+/g, ' ').trim();
  const hl = { id: uid(), ch: S.ch, start, end, color, note: overlapping.map((o) => o.note).filter(Boolean).join('\n'), text: text.slice(0, 2000), created: Date.now() };
  if (withNote) {
    const note = await inputDialog('Add a note', { quote: text.length > 220 ? text.slice(0, 220) + '…' : text, value: hl.note, placeholder: 'Your thoughts…' });
    if (note === null) return;
    if (typeof note === 'string') hl.note = note.trim();
  }
  S.book.highlights = [...all.filter((x) => !overlapping.includes(x)), hl];
  await putBook(S.book);
  await renderChapter(S.ch, { off: keepOff });
}

async function editHighlight(id) {
  const hl = (S.book.highlights || []).find((x) => x.id === id);
  if (!hl) return;
  const res = await inputDialog('Highlight', { quote: hl.text.length > 260 ? hl.text.slice(0, 260) + '…' : hl.text, value: hl.note || '', placeholder: 'Add a note…', allowDelete: true });
  if (res === null) return;
  const keepOff = pageStart(S.page);
  if (res.delete) S.book.highlights = S.book.highlights.filter((x) => x !== hl);
  else hl.note = res.trim();
  await putBook(S.book);
  await renderChapter(S.ch, { off: keepOff });
}

// ------------------------------------------------------------------ read aloud
// Uses the phone's own text-to-speech voices (works offline, nothing leaves the device).
// Speaks one sentence at a time so it can highlight the sentence, follow along page by page,
// and survive platform quirks with long utterances.

const T = { on: false, playing: false, sents: [], i: 0, ch: -1, token: 0, turning: false, page: -1 };
const RATES = [0.8, 1, 1.15, 1.3, 1.5, 1.75, 2];
const ttsOk = () => 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

function englishish(v) { return /^en(-|_|$)/i.test(v.lang); }
function voiceScore(v) {
  let s = 0;
  if (/premium/i.test(v.name)) s += 50;
  if (/enhanced|natural|neural|wavenet|online/i.test(v.name)) s += 40;
  if (/siri/i.test(v.name)) s += 35;
  if (/google/i.test(v.name)) s += 20;
  if (/samantha|ava|zoe|evan|nathan|allison|tom|karen|daniel|serena|moira/i.test(v.name)) s += 10;
  if (/compact|eloquence|novelty|whisper|bad news|bells|boing|bubbles|cellos|jester|organ|trinoids|zarvox|albert|fred|junior|ralph|kathy|superstar|grandpa|grandma|rocko|sandy|shelley|reed|flo|eddy/i.test(v.name)) s -= 60;
  if (/^en-(US|GB)/i.test(v.lang)) s += 5;
  if (v.localService) s += 2;
  return s;
}
function voices() {
  const all = ttsOk() ? speechSynthesis.getVoices() : [];
  const en = all.filter(englishish);
  return (en.length ? en : all).sort((a, b) => voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
}
function chosenVoice() {
  const list = voices();
  return list.find((v) => v.voiceURI === settings.ttsVoice) || list[0] || null;
}

// Natural (AI) voice: settings.ttsVoice = 'ai:<voice id>'. Audio plays through an <audio> element,
// which also gives lock-screen play/pause on phones.
const naturalId = () => (settings.ttsVoice || '').startsWith('ai:') ? settings.ttsVoice.slice(3) : '';
const NV = () => import('./natural-voice.js');
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YQAAAAA=';
let player = null;
const ahead = new Map(); // `${ch}:${start}:${rate}` -> Promise<blob url>

function getPlayer() {
  if (!player) {
    player = new Audio();
    player.preload = 'auto';
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older Safari */ }
  }
  return player;
}
/** Call inside a tap: phones only let audio start from a user gesture, once. */
function unlockAudio() {
  if (!naturalId()) return;
  const a = getPlayer();
  if (a.src) return;
  a.src = SILENT;
  a.play().catch(() => {});
}
function halt() {
  if (ttsOk() && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
  if (player) { player.onended = null; player.onerror = null; player.pause(); }
}
function synthFor(ch, sent) {
  const id = naturalId();
  const k = `${id}:${ch}:${sent.start}:${settings.ttsRate}`;
  if (!ahead.has(k)) {
    const p = NV().then((m) => m.synth(id, sent.text, settings.ttsRate));
    p.catch(() => {});
    ahead.set(k, p);
    while (ahead.size > 8) {
      const [oldK, oldP] = ahead.entries().next().value;
      ahead.delete(oldK);
      oldP.then((u) => setTimeout(() => URL.revokeObjectURL(u), 60000), () => {});
    }
  }
  return ahead.get(k);
}
function mediaSession() {
  const ms = navigator.mediaSession;
  if (!ms) return;
  try {
    ms.metadata = new MediaMetadata({ title: S.book?.title || 'Folio', artist: S.book?.author || '', album: S.chapters?.[S.ch]?.title || '' });
    ms.setActionHandler('play', () => ttsResume());
    ms.setActionHandler('pause', () => ttsPause());
    ms.setActionHandler('previoustrack', () => ttsSkip(-1));
    ms.setActionHandler('nexttrack', () => ttsSkip(1));
    ms.playbackState = T.playing ? 'playing' : 'paused';
  } catch { /* partial support */ }
}

async function speakNatural(sent, token) {
  let url;
  try {
    url = await synthFor(T.ch, sent);
  } catch (e) {
    if (token !== T.token) return;
    console.warn('natural voice', e);
    toast('The AI voice couldn’t start, so the device voice is reading instead');
    settings.ttsVoice = '';
    return ttsSpeak();
  }
  if (token !== T.token) return;
  // Prepare the next two sentences while this one plays, so there are no gaps.
  for (const n of [T.sents[T.i + 1], T.sents[T.i + 2]]) if (n) synthFor(T.ch, n);
  const a = getPlayer();
  a.onended = () => { if (token !== T.token) return; T.i++; ttsSpeak(); };
  a.onerror = () => { if (token !== T.token) return; T.i++; setTimeout(ttsSpeak, 50); };
  a.src = url;
  a.playbackRate = 1;
  mediaSession();
  try {
    await a.play();
  } catch (e) {
    if (token !== T.token) return;
    if (e.name === 'NotAllowedError') { ttsPause(); toast('Tap play to start reading'); }
  }
}

/** Sentences of the current chapter as DOM-text offsets, never crossing a paragraph/heading boundary. */
function buildSentences() {
  const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figcaption,td,th,dt,dd,caption';
  const runs = [];
  let cur = null, lastBlock = null;
  S.nodes.forEach((n, i) => {
    const b = n.parentElement?.closest(BLOCK) || n.parentElement;
    if (!cur || b !== lastBlock) { cur = { start: S.starts[i], end: S.starts[i] }; runs.push(cur); lastBlock = b; }
    cur.end = S.starts[i] + n.data.length;
  });
  const full = S.nodes.map((n) => n.data).join('');
  const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
  const out = [];
  const push = (a, b) => {
    const raw = full.slice(a, b);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    a += lead; b = a + text.length;
    // Very long sentences: break at a comma/semicolon so highlighting and pausing stay responsive.
    let from = a;
    while (b - from > 260) {
      const chunk = full.slice(from, from + 260);
      const cut = Math.max(chunk.lastIndexOf(', '), chunk.lastIndexOf('; '), chunk.lastIndexOf(' — '), chunk.lastIndexOf(': '));
      const at = cut > 80 ? cut + 1 : chunk.lastIndexOf(' ') > 80 ? chunk.lastIndexOf(' ') : 260;
      out.push({ start: from, end: from + at });
      from += at;
      while (from < b && /\s/.test(full[from])) from++;
    }
    if (b > from) out.push({ start: from, end: b });
  };
  for (const r of runs) {
    const text = full.slice(r.start, r.end);
    if (seg) for (const x of seg.segment(text)) push(r.start + x.index, r.start + x.index + x.segment.length);
    else for (const m of text.matchAll(/[^.!?…]+(?:[.!?…]+["”’)\]]*|$)\s*/g)) push(r.start + m.index, r.start + m.index + m[0].length);
  }
  return out.map((x) => ({ ...x, text: full.slice(x.start, x.end).replace(/\s+/g, ' ') }));
}

function domRange(start, end) {
  const r = document.createRange();
  const a = nodeIndexAt(start), b = nodeIndexAt(Math.max(start, end - 1));
  r.setStart(S.nodes[a], Math.min(start - S.starts[a], S.nodes[a].data.length));
  r.setEnd(S.nodes[b], Math.min(end - S.starts[b], S.nodes[b].data.length));
  return r;
}
function ttsMark(sent) {
  if (!window.CSS?.highlights || typeof Highlight === 'undefined') return;
  if (!sent) { CSS.highlights.delete('tts'); return; }
  try { CSS.highlights.set('tts', new Highlight(domRange(sent.start, sent.end))); } catch { /* stale nodes */ }
}

function ttsUi() {
  if (el.root.classList.contains('tts-on') !== T.on) {
    el.root.classList.toggle('tts-on', T.on);
    // Make room for the player so it never covers the text.
    T.turning = true;
    relayout();
    T.turning = false;
  }
  el.ttsBar.hidden = !T.on;
  $('#r-tts-btn').classList.toggle('active', T.on);
  const play = el.ttsBar.querySelector('[data-tts="toggle"]');
  play.setAttribute('aria-label', T.playing ? 'Pause' : 'Play');
  play.querySelector('use').setAttribute('href', T.playing ? '#i-pause' : '#i-play');
  el.ttsBar.querySelector('[data-tts="rate"]').textContent = `${settings.ttsRate}×`;
}

function ttsStartAt(off) {
  T.sents = buildSentences();
  T.ch = S.ch;
  // First sentence that starts on this page (a sentence running in from the previous page is skipped,
  // so following along never flips back a page).
  let i = T.sents.findIndex((x) => x.start >= off);
  if (i < 0) i = T.sents.findIndex((x) => x.end > off);
  T.i = Math.max(0, i);
}

async function ttsStart() {
  if (!ttsOk() && !naturalId()) { toast('Read aloud isn’t available in this browser'); return; }
  unlockAudio();
  T.on = true;
  ttsStartAt(pageStart(S.page));
  setChrome(false);
  T.playing = true;
  ttsUi();
  ttsSpeak();
}

function ttsStop() {
  if (!T.on) return;
  T.on = false;
  T.playing = false;
  T.token++;
  halt();
  ttsMark(null);
  ttsUi();
  if (navigator.mediaSession) navigator.mediaSession.playbackState = 'none';
}

function ttsPause() {
  T.playing = false;
  T.token++;
  halt();
  ttsUi();
  if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused';
}

function ttsResume() {
  unlockAudio();
  if (T.ch !== S.ch) ttsStartAt(pageStart(S.page));
  T.playing = true;
  ttsUi();
  ttsSpeak();
}

async function ttsSpeak() {
  if (!T.on || !T.playing) return;
  const token = ++T.token;
  if (T.ch !== S.ch) ttsStartAt(pageStart(S.page));
  if (T.i >= T.sents.length) {
    // End of chapter: carry on into the next one.
    if (S.ch < S.chapters.length - 1) {
      T.turning = true;
      await renderChapter(S.ch + 1, {});
      T.turning = false;
      if (token !== T.token) return;
      ttsStartAt(0);
      return ttsSpeak();
    }
    toast('You’ve reached the end');
    return ttsStop();
  }
  const sent = T.sents[T.i];
  // Follow along: turn to the page this sentence starts on.
  const p = pageOfOffset(sent.start);
  if (p !== S.page) { T.turning = true; setPage(p); T.page = p; T.turning = false; }
  ttsMark(sent);
  if (naturalId()) return speakNatural(sent, token);
  if (player) player.pause();
  const u = new SpeechSynthesisUtterance(sent.text);
  const v = chosenVoice();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US';
  u.rate = settings.ttsRate;
  u.onend = () => { if (token !== T.token) return; T.i++; ttsSpeak(); };
  u.onerror = (e) => {
    if (token !== T.token || e.error === 'interrupted' || e.error === 'canceled') return;
    if (e.error === 'not-allowed') { ttsPause(); toast('Tap play to start reading'); return; }
    T.i++;
    setTimeout(ttsSpeak, 50);
  };
  if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function ttsSkip(d) {
  T.i = Math.max(0, Math.min(T.sents.length - 1, T.i + d));
  if (T.playing) { halt(); ttsSpeak(); }
  else { ttsMark(T.sents[T.i]); const p = pageOfOffset(T.sents[T.i].start); if (p !== S.page) { T.turning = true; setPage(p); T.turning = false; } }
}

/** The reader turned the page by hand while listening: continue from the top of that page. */
function ttsUserTurned() {
  if (!T.on || T.turning) return;
  T.token++;
  halt();
  ttsStartAt(pageStart(S.page));
  if (T.playing) ttsSpeak(); else ttsMark(null);
}

function previewSystem(v) {
  const u = new SpeechSynthesisUtterance('This is how I will read your book.');
  u.voice = v; u.lang = v.lang; u.rate = settings.ttsRate;
  halt();
  speechSynthesis.speak(u);
}

async function previewNatural(id) {
  const a = getPlayer();
  try {
    const url = await (await NV()).synth(id, 'This is how I will read your book.', settings.ttsRate);
    if (T.playing) return;
    a.onended = null;
    a.src = url;
    await a.play();
  } catch (e) { toast(e.message || 'Couldn’t play the voice'); }
}

const dl = { id: '', pct: 0, ctrl: null }; // voice download in progress (survives closing the sheet)

async function openVoices() {
  const tip = $('#voice-tip');
  const nv = await NV();
  let have = await nv.installed().catch(() => []);
  const render = () => {
    const list = voices();
    const ai = naturalId();
    const cur = ai ? null : chosenVoice();
    tip.hidden = true;
    const rows = [];
    if (nv.naturalSupported()) {
      rows.push(h('h3', { class: 'voice-h' }, 'Natural AI voices'));
      rows.push(h('p', { class: 'voice-note' }, have.length
        ? 'Made on your phone, so they work offline and nothing you read leaves it. Older phones may pause briefly between sentences.'
        : `Much more natural than the built-in voices. Download one once (about ${63 + nv.ENGINE_MB} MB, best on Wi-Fi); after that it works offline, and nothing you read leaves your phone.`));
      for (const v of nv.NATURAL) {
        const isHave = have.includes(v.id);
        const busy = dl.id === v.id;
        const sub = busy ? `Downloading… ${Math.round(dl.pct * 100)}%` : isHave ? v.desc : `${v.desc} · ${v.mb + (have.length ? 0 : nv.ENGINE_MB)} MB`;
        rows.push(h('div', { class: 'voice-row' },
          h('button', {
            class: 'pod-item voice-item' + (ai === v.id ? ' on' : ''),
            disabled: !isHave && (busy || !!dl.id),
            onclick: async () => {
              if (isHave) {
                unlockAudio();
                settings.ttsVoice = 'ai:' + v.id;
                if (T.playing) ttsPause();
                render();
                previewNatural(v.id);
                return;
              }
              dl.id = v.id; dl.pct = 0; dl.ctrl = new AbortController();
              render();
              try {
                await nv.download(v.id, (p) => { dl.pct = p; if (sheetOpen('sheet-voice')) render(); }, dl.ctrl.signal);
                have = await nv.installed();
                settings.ttsVoice = 'ai:' + v.id;
                toast(`${v.name} is ready`);
              } catch (e) {
                if (e.name !== 'AbortError') toast(navigator.onLine === false ? 'You’re offline. Try again on Wi-Fi.' : 'The download didn’t finish. Try again.');
              }
              dl.id = '';
              if (sheetOpen('sheet-voice')) render();
            },
          }, h('b', {}, v.name), h('small', {}, sub)),
          busy ? h('button', { class: 'voice-act', onclick: () => dl.ctrl?.abort() }, 'Cancel')
            : isHave ? h('button', { class: 'voice-act', 'aria-label': `Remove ${v.name}`, onclick: async () => {
              if (!(await confirmDialog(`Remove ${v.name}?`, 'This frees up space. You can download it again any time.', 'Remove', { danger: true }))) return;
              await nv.remove(v.id);
              have = await nv.installed();
              if (naturalId() === v.id) settings.ttsVoice = '';
              render();
            } }, 'Remove')
            : h('span', { class: 'voice-act dl' }, 'Get')));
      }
      rows.push(h('h3', { class: 'voice-h' }, 'Device voices'));
    }
    rows.push(h('p', { class: 'voice-note' }, isIOS()
      ? 'For better device voices, download an Enhanced or Premium voice: iPhone Settings → Accessibility → Spoken Content → Voices → English.'
      : 'Built into your device. Voices marked Natural, Enhanced or Google usually sound best.'));
    if (list.length) {
      for (const v of list.slice(0, 60)) rows.push(h('button', {
        class: 'pod-item voice-item' + (cur && v.voiceURI === cur.voiceURI ? ' on' : ''),
        onclick: () => { settings.ttsVoice = v.voiceURI; if (T.playing) ttsPause(); render(); previewSystem(v); },
      }, h('b', {}, v.name.replace(/\s*\(.*?\)\s*$/, '')), h('small', {}, [v.lang, voiceScore(v) >= 35 ? 'high quality' : '', v.localService ? '' : 'needs internet'].filter(Boolean).join(' · '))));
    } else rows.push(h('p', { class: 'pod-status' }, 'No device voices found.'));
    $('#voice-list').replaceChildren(...rows);
  };
  render();
  if (ttsOk()) speechSynthesis.onvoiceschanged = render;
  openSheet('sheet-voice');
}

// ------------------------------------------------------------------ panels

function pctOf(ch, off) {
  return Math.round(((S.chStart[ch] + off) / (S.book.totalChars || 1)) * 100);
}

function openToc(tab = 'toc') {
  openSheet('sheet-toc');
  showTab(tab);
}

function showTab(tab) {
  for (const b of $$('#sheet-toc [role=tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  const body = $('#toc-body');
  body.replaceChildren();
  if (tab === 'toc') {
    const cur = currentTocEntry();
    let curEl = null;
    for (const t of S.book.toc || []) {
      const b = h('button', { class: `toc-item lvl-${Math.min(t.level, 3)}${t === cur ? ' current' : ''}`, onclick: () => { closeSheet('sheet-toc'); goTo({ ch: t.ch, anchor: t.anchor }); } },
        h('span', { class: 'toc-t' }, t.title),
        h('span', { class: 'toc-p' }, `${pctOf(t.ch, 0)}%`));
      if (t === cur) curEl = b;
      body.append(b);
    }
    if (curEl) requestAnimationFrame(() => curEl.scrollIntoView({ block: 'center' }));
  } else if (tab === 'marks') {
    const list = [...(S.book.bookmarks || [])].sort((a, b) => a.ch - b.ch || a.off - b.off);
    if (!list.length) body.append(h('p', { class: 'empty-note' }, 'No bookmarks yet. Tap the top-right corner of any page, or the ribbon button, to bookmark it.'));
    for (const m of list) {
      body.append(h('div', { class: 'note-item' },
        h('button', { class: 'note-main', onclick: () => { closeSheet('sheet-toc'); goTo({ ch: m.ch, off: m.off }); } },
          h('span', { class: 'note-meta' }, `${S.book.chapters[m.ch]?.title || ''} · ${pctOf(m.ch, m.off)}% · ${fmtDate(m.created)}`),
          h('span', { class: 'note-text' }, m.snippet || '')),
        h('button', { class: 'icon-btn sm', 'aria-label': 'Delete bookmark', onclick: async () => { S.book.bookmarks = S.book.bookmarks.filter((x) => x !== m); await putBook(S.book); updateRibbon(); showTab('marks'); } }, icon('trash'))));
    }
  } else {
    const list = [...(S.book.highlights || [])].sort((a, b) => a.ch - b.ch || a.start - b.start);
    if (!list.length) body.append(h('p', { class: 'empty-note' }, 'No highlights yet. Press and hold on text, select it, then pick a colour.'));
    else body.append(h('div', { class: 'row end' }, h('button', { class: 'btn sm', onclick: exportNotes }, icon('copy'), ' Copy all as text')));
    for (const x of list) {
      body.append(h('div', { class: 'note-item' },
        h('button', { class: 'note-main', onclick: () => { closeSheet('sheet-toc'); goTo({ ch: x.ch, off: x.start }); } },
          h('span', { class: 'note-meta' }, h('i', { class: `dot c-${x.color}` }), `${S.book.chapters[x.ch]?.title || ''} · ${pctOf(x.ch, x.start)}%`),
          h('span', { class: 'note-text quote' }, x.text),
          x.note ? h('span', { class: 'note-note' }, x.note) : null),
        h('button', { class: 'icon-btn sm', 'aria-label': 'Delete highlight', onclick: async () => { S.book.highlights = S.book.highlights.filter((y) => y !== x); await putBook(S.book); if (x.ch === S.ch) await renderChapter(S.ch, { off: pageStart(S.page) }); showTab('notes'); } }, icon('trash'))));
    }
  }
}

async function exportNotes() {
  const list = [...(S.book.highlights || [])].sort((a, b) => a.ch - b.ch || a.start - b.start);
  const lines = [`${S.book.title}${S.book.author ? ' — ' + S.book.author : ''}`, ''];
  for (const x of list) {
    lines.push(`“${x.text}” (${S.book.chapters[x.ch]?.title || ''}, ${pctOf(x.ch, x.start)}%)`);
    if (x.note) lines.push(`Note: ${x.note}`);
    lines.push('');
  }
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    toast('Highlights copied');
  } catch { toast('Couldn’t access the clipboard'); }
}

function openSearch(q = '') {
  openSheet('sheet-search');
  const inp = $('#search-input');
  if (q) { inp.value = q; runSearch(q); }
  else setTimeout(() => inp.focus(), 250);
}

function runSearch(q) {
  const out = $('#search-results');
  out.replaceChildren();
  q = q.trim();
  if (q.length < 2) { $('#search-count').textContent = 'Type at least 2 characters.'; return; }
  const ql = q.toLowerCase();
  let count = 0;
  const MAX = 300;
  for (let ch = 0; ch < S.chapters.length && count < MAX; ch++) {
    const text = plainText(ch);
    const low = text.toLowerCase();
    let i = low.indexOf(ql);
    let headerAdded = false;
    while (i >= 0 && count < MAX) {
      if (!headerAdded) { out.append(h('div', { class: 'search-ch' }, S.book.chapters[ch]?.title || `Section ${ch + 1}`)); headerAdded = true; }
      const a = Math.max(0, i - 60), b = Math.min(text.length, i + q.length + 80);
      const pos = i;
      out.append(h('button', { class: 'search-hit', onclick: () => { closeSheet('sheet-search'); goTo({ ch, off: pos, flash: { start: pos, end: pos + q.length } }); } },
        (a > 0 ? '…' : '') + text.slice(a, i).replace(/\s+/g, ' '),
        h('b', {}, text.slice(i, i + q.length)),
        text.slice(i + q.length, b).replace(/\s+/g, ' ') + (b < text.length ? '…' : '')));
      count++;
      i = low.indexOf(ql, i + ql.length);
    }
  }
  $('#search-count').textContent = count ? `${count >= MAX ? MAX + '+' : count} result${count === 1 ? '' : 's'}` : 'No matches.';
}

function openAa() {
  openSheet('sheet-aa');
  renderAa();
}

function seg(container, options, key) {
  container.replaceChildren(...options.map(([v, label]) =>
    h('button', { class: settings[key] === v ? 'on' : '', 'aria-pressed': String(settings[key] === v), onclick: () => { settings[key] = v; renderAa(); restyle(); } }, label)));
}

function renderAa() {
  $('#aa-fonts').replaceChildren(...FONTS.map((f) => {
    const b = h('button', { class: 'font-btn' + (settings.font === f.id ? ' on' : ''), onclick: () => { settings.font = f.id; renderAa(); restyle(); } }, 'Aa', h('small', {}, f.label));
    b.style.fontFamily = f.stack;
    return b;
  }));
  $('#aa-size').textContent = String(settings.size);
  seg($('#aa-lh'), [['tight', 'Tight'], ['normal', 'Normal'], ['loose', 'Loose']], 'lh');
  seg($('#aa-margin'), [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']], 'margin');
  seg($('#aa-align'), [['justify', 'Justified'], ['left', 'Left']], 'align');
  seg($('#aa-anim'), [['slide', 'Slide'], ['none', 'Instant']], 'anim');
  themeSwatches($('#aa-themes'), restyle);
  $('#aa-wake').checked = !!settings.wake;
}

export function themeSwatches(container, after) {
  container.replaceChildren(...THEMES.map((t) => {
    const b = h('button', { class: 'theme-sw' + (settings.theme === t.id ? ' on' : ''), 'aria-label': `${t.name} theme`, 'aria-pressed': String(settings.theme === t.id), onclick: () => { settings.theme = t.id; applyTheme(); themeSwatches(container, after); after?.(); } },
      h('span', { class: 'sw-chip' }, 'Aa'), h('small', {}, t.name));
    b.querySelector('.sw-chip').style.background = t.bg;
    b.querySelector('.sw-chip').style.color = t.fg;
    return b;
  }));
}

const restyle = () => { if (!S.open) return; const off = pageStart(S.page); applyLayoutVars(); S.startCache.clear(); countPages(); setPage(pageOfOffset(off), false); };

// ------------------------------------------------------------------ wake lock

async function updateWake() {
  if (!S.open || !settings.wake || !('wakeLock' in navigator)) { releaseWake(); return; }
  try { S.wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not allowed now */ }
}
function releaseWake() { S.wakeLock?.release?.().catch(() => {}); S.wakeLock = null; }

// ------------------------------------------------------------------ links

async function followLink(a) {
  const href = a.getAttribute('href') || '';
  if (href.startsWith('#f-')) {
    const id = href.slice(1);
    for (let ch = 0; ch < S.chapters.length; ch++) {
      if (S.chapters[ch].html.includes(`id="${id}"`)) { goTo({ ch, anchor: id }); return; }
    }
    toast('That link points outside this book.');
    return;
  }
  if (/^https?:\/\//i.test(href)) {
    let host = '';
    try { host = new URL(href).hostname; } catch { return; }
    const ok = await confirmDialog('Open link?', `This leaves Folio and opens ${host} in your browser:\n\n${href.slice(0, 300)}`, 'Open');
    if (ok) window.open(href, '_blank', 'noopener,noreferrer');
  }
}

// ------------------------------------------------------------------ input

export function initReader() {
  Object.assign(el, {
    root: $('#reader'),
    viewport: $('#r-viewport'),
    topZone: $('#r-topzone'),
    page: $('#r-page'),
    ribbon: $('#r-ribbon'),
    statusL: $('#r-status-left'),
    statusR: $('#r-status-right'),
    title: $('#r-title'),
    chapter: $('#r-chapter'),
    loc: $('#r-loc'),
    slider: $('#r-slider'),
    selBar: $('#sel-bar'),
    ttsBar: $('#tts-bar'),
    bmBtn: $('#r-bm-btn'),
  });

  $('#r-close').onclick = () => closeReader();
  $('#r-toc-btn').onclick = () => openToc('toc');
  $('#r-search-btn').onclick = () => openSearch();
  $('#r-aa-btn').onclick = () => openAa();
  $('#r-tts-btn').onclick = () => (T.on ? ttsStop() : ttsStart());
  el.ttsBar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-tts]')?.dataset.tts;
    if (act === 'toggle') T.playing ? ttsPause() : ttsResume();
    if (act === 'back') ttsSkip(-1);
    if (act === 'fwd') ttsSkip(1);
    if (act === 'stop') ttsStop();
    if (act === 'voice') openVoices();
    if (act === 'rate') {
      settings.ttsRate = RATES[(RATES.indexOf(settings.ttsRate) + 1) % RATES.length] || 1;
      ttsUi();
      if (T.playing) { halt(); ttsSpeak(); }
    }
  });
  if (ttsOk()) speechSynthesis.getVoices(); // starts loading the voice list
  el.bmBtn.onclick = () => toggleBookmark();
  el.statusL.onclick = (e) => {
    e.stopPropagation();
    const i = STATUS_MODES.indexOf(settings.status);
    settings.status = STATUS_MODES[(i + 1) % STATUS_MODES.length];
    updateStatus();
    if (settings.status === 'none') toast('Progress hidden. Tap the same spot to show it again.');
  };
  $$('#sheet-toc [role=tab]').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  $('#search-form').onsubmit = (e) => { e.preventDefault(); runSearch($('#search-input').value); $('#search-input').blur(); };
  $('#aa-smaller').onclick = () => { settings.size = Math.max(12, settings.size - 1); renderAa(); restyle(); };
  $('#aa-bigger').onclick = () => { settings.size = Math.min(40, settings.size + 1); renderAa(); restyle(); };
  $('#aa-wake').onchange = (e) => { settings.wake = e.target.checked; updateWake(); };

  // slider
  el.slider.oninput = () => {
    const g = (+el.slider.value / 1000) * S.book.totalChars;
    let ch = 0;
    for (let i = 0; i < S.chStart.length; i++) if (S.chStart[i] <= g) ch = i;
    el.chapter.textContent = S.book.chapters[ch]?.title || '';
    el.loc.textContent = `${Math.round(+el.slider.value / 10)}%`;
  };
  el.slider.onchange = () => goToGlobal(Math.floor((+el.slider.value / 1000) * S.book.totalChars));

  // selection → highlight bar
  let barTouched = 0;
  document.addEventListener('selectionchange', debounce(() => {
    if (!S.open) return;
    const s = selectionInPage();
    if (s) { lastSel = { ...s, ch: S.ch }; showSelBar(); return; }
    // A collapse caused by touching the bar itself shouldn't close it.
    if (activeHl || Date.now() - barTouched < 600) return;
    lastSel = null;
    hideSelBar();
  }, 120));
  el.selBar.addEventListener('pointerdown', () => (barTouched = Date.now()), true);
  el.selBar.addEventListener('pointerdown', (e) => e.preventDefault()); // keep selection alive
  el.selBar.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    barTouched = Date.now();
    const act = b.dataset.sel;
    if (act === 'close') return clearSel();
    if (activeHl) {
      const id = activeHl;
      const hl = (S.book.highlights || []).find((x) => x.id === id);
      if (b.dataset.hl) return recolorHighlight(id, b.dataset.hl);
      if (act === 'remove') return removeHighlight(id);
      if (act === 'note') { hideSelBar(); return editHighlight(id); }
      if (act === 'copy' && hl) {
        try { await navigator.clipboard.writeText(hl.text); toast('Copied'); } catch { toast('Couldn’t access the clipboard'); }
        hideSelBar();
      }
      return;
    }
    if (b.dataset.hl) return addHighlight(b.dataset.hl);
    const s = currentSel();
    if (act === 'note') return addHighlight('yellow', true);
    if (act === 'copy' && s) {
      try { await navigator.clipboard.writeText(s.text); toast('Copied'); } catch { toast('Couldn’t access the clipboard'); }
      clearSel();
    }
    if (act === 'search' && s) { clearSel(); openSearch(s.text.slice(0, 80)); }
  });

  // swipe with drag-follow
  let drag = null;
  let suppressClick = false;
  let lastPointer = 'touch';
  el.viewport.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    if (e.button !== 0 || !S.open) return;
    drag = { x: e.clientX, y: e.clientY, t: Date.now(), dx: 0, active: false, id: e.pointerId };
  });
  el.viewport.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3 && getSelection().isCollapsed && e.pointerType !== 'mouse') drag.active = true;
      else return;
    }
    if (!getSelection().isCollapsed) { cancelDrag(); return; }
    drag.dx = dx;
    el.page.classList.add('no-trans');
    const edge = (S.page === 0 && S.ch === 0 && dx > 0) || (S.page === S.pageCount - 1 && S.ch === S.chapters.length - 1 && dx < 0);
    el.page.style.transform = `translate3d(${-S.page * S.vw + (edge ? dx / 4 : dx)}px,0,0)`;
  });
  const cancelDrag = () => {
    if (drag?.active) { el.page.classList.remove('no-trans'); setPage(S.page); }
    drag = null;
  };
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 50);
    el.page.classList.remove('no-trans');
    const fast = Math.abs(d.dx) / Math.max(1, Date.now() - d.t) > 0.35;
    if (d.dx < -60 || (fast && d.dx < -20)) next();
    else if (d.dx > 60 || (fast && d.dx > 20)) prev();
    else setPage(S.page);
  };
  el.viewport.addEventListener('pointerup', endDrag);
  el.viewport.addEventListener('pointercancel', () => cancelDrag());

  // taps
  el.viewport.addEventListener('click', (e) => {
    if (suppressClick || !S.open) return;
    const sel = getSelection();
    if (!sel.isCollapsed || !el.selBar.hidden) { clearSel(); return; }
    const a = e.target.closest('a[href]');
    if (a) { e.preventDefault(); followLink(a); return; }
    const pic = e.target.closest('img');
    if (pic && el.page.contains(pic) && !S.chromeOn) { import('./viewer.js').then((v) => v.viewImage(pic.src)); return; }
    const mark = e.target.closest('mark.hl');
    if (mark && !S.chromeOn) { showSelBar(mark.dataset.hl); return; }
    // Touch: a tap only shows/hides the toolbars; swipes turn pages.
    // Mouse: clicking the outer edges still turns pages (there's no swipe on desktop).
    if (lastPointer === 'mouse' && !S.chromeOn) {
      const r = el.viewport.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      if (x < 0.2) return prev();
      if (x > 0.8) return next();
    }
    setChrome(!S.chromeOn);
  });
  // the strip above the text (where the bookmark ribbon sits) also toggles the toolbars
  el.topZone.addEventListener('click', () => { if (S.open) setChrome(!S.chromeOn); });
  // top/bottom bars: tapping empty area of chrome shouldn't fall through
  $('#r-status').addEventListener('click', (e) => { if (e.target === e.currentTarget) setChrome(!S.chromeOn); });

  document.addEventListener('keydown', (e) => {
    if (!S.open || sheetOpen() || /input|textarea|select/i.test(document.activeElement?.tagName)) return;
    if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); next(); }
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); prev(); }
    else if (e.key === 'Escape') { if (S.chromeOn) setChrome(false); else closeReader(); }
  });

  addEventListener('resize', debounce(relayout, 180));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveProgress.flush();
    else if (S.open) { S.lastTurn = 0; updateWake(); }
  });
  addEventListener('pagehide', () => saveProgress.flush());
}
