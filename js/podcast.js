// Podcast transcripts → books.
// Finds a show (Apple Podcasts link, RSS feed or a search by name), lists its episodes, and turns a
// published transcript (Podcasting 2.0 <podcast:transcript>: JSON, WebVTT, SRT, plain text or HTML)
// into a book with speaker names, timestamps and ~15-minute parts (or the show's own chapters).
// Nothing is transcribed here: it only works for shows that publish a transcript file.
import { escapeHtml, checkAbort } from './util.js';
import { save } from './import.js';

const MAX_FEED = 30 * 1024 * 1024;
const PART_SECONDS = 15 * 60;

// ---------------------------------------------------------------- network

async function get(url, signal, { limit = MAX_FEED, as = 'text' } = {}) {
  let res;
  try {
    res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'follow', signal });
  } catch (e) {
    checkAbort(signal);
    const err = new Error('blocked');
    err.cors = true;
    throw err;
  }
  if (!res.ok) throw new Error(`The podcast server answered “${res.status}”. Try again later.`);
  if (+res.headers.get('content-length') > limit) throw new Error('That file is too large.');
  const text = await res.text();
  if (text.length > limit) throw new Error('That file is too large.');
  return as === 'json' ? JSON.parse(text) : text;
}

const httpsOnly = (u) => {
  try { const x = new URL(u); if (x.protocol === 'http:') x.protocol = 'https:'; return x.protocol === 'https:' ? x.href : null; } catch { return null; }
};

// ---------------------------------------------------------------- finding shows

export const isApplePodcastsLink = (s) => /^https?:\/\/(?:[\w-]+\.)?podcasts\.apple\.com\//i.test((s || '').trim());

/** Search Apple's public podcast directory by name. */
export async function searchShows(term, signal) {
  const url = `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=25&term=${encodeURIComponent(term)}`;
  const data = await get(url, signal, { as: 'json' }).catch((e) => { if (e.cors) throw new Error('Couldn’t reach the podcast directory. Check your connection.'); throw e; });
  return (data.results || []).filter((r) => r.feedUrl).map((r) => ({
    id: r.collectionId, title: r.collectionName, author: r.artistName, feedUrl: httpsOnly(r.feedUrl),
  })).filter((r) => r.feedUrl);
}

/**
 * Turn whatever the user gave us into a show with its episode list.
 * Returns { show, episodes, focus } where focus is the episode an Apple link pointed at (if any).
 */
export async function resolvePodcast(input, signal) {
  input = (input || '').trim();
  const link = input.match(/https?:\/\/\S+/i)?.[0];
  if (link && isApplePodcastsLink(link)) {
    const u = new URL(link);
    const showId = u.pathname.match(/\/id(\d+)/)?.[1];
    const epId = u.searchParams.get('i');
    if (!showId) throw new Error('That Apple Podcasts link doesn’t point to a show.');
    const look = await get(`https://itunes.apple.com/lookup?id=${showId}&entity=podcastEpisode&limit=200`, signal, { as: 'json' })
      .catch((e) => { if (e.cors) throw new Error('Couldn’t reach Apple’s podcast directory. Check your connection.'); throw e; });
    const showRec = (look.results || []).find((r) => r.wrapperType === 'track' && r.feedUrl);
    const feedUrl = httpsOnly(showRec?.feedUrl);
    if (!feedUrl) throw new Error('Apple doesn’t list a public feed for this show (it may be an Apple-only subscription show), so there’s no transcript Folio can get.');
    const { show, episodes } = await loadFeed(feedUrl, signal);
    let focus = null;
    if (epId) {
      const ep = (look.results || []).find((r) => String(r.trackId) === epId);
      if (ep) focus = episodes.find((e) => ep.episodeGuid && e.guid === ep.episodeGuid) || episodes.find((e) => e.title.trim() === (ep.trackName || '').trim()) || null;
    }
    return { show, episodes, focus };
  }
  if (!link) throw new Error('Paste an Apple Podcasts link or an RSS feed link, or search by show name.');
  const url = httpsOnly(link);
  if (!url) throw new Error('Only https:// links can be opened.');
  return { ...(await loadFeed(url, signal)), focus: null };
}

// ---------------------------------------------------------------- feeds

const txt = (el, sel) => el?.getElementsByTagName(sel)?.[0]?.textContent?.trim() || '';
const ownTxt = (el, name) => [...el.children].find((c) => c.tagName === name)?.textContent?.trim() || '';

export function looksLikeFeed(text) {
  const head = text.slice(0, 3000);
  return /<rss[\s>]/i.test(head) && /<enclosure\b|<item[\s>]/i.test(text.slice(0, 200000));
}

export async function loadFeed(feedUrl, signal) {
  let xml;
  try { xml = await get(feedUrl, signal); } catch (e) {
    if (e.cors) throw new Error('This show’s feed server doesn’t allow other apps to read it, so Folio can’t check it for transcripts.');
    throw e;
  }
  return parseFeed(xml, feedUrl);
}

export function parseFeed(xml, feedUrl) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const channel = doc.getElementsByTagName('channel')[0];
  if (!channel || doc.getElementsByTagName('parsererror').length) throw new Error('That link isn’t a podcast feed.');
  const show = {
    title: ownTxt(channel, 'title') || 'Podcast',
    author: ownTxt(channel, 'itunes:author') || txt(channel, 'itunes:name') || '',
    feedUrl,
  };
  const episodes = [...channel.getElementsByTagName('item')].map((item) => {
    const transcripts = [...item.getElementsByTagName('podcast:transcript')]
      .map((t) => ({ url: httpsOnly(t.getAttribute('url') || ''), type: (t.getAttribute('type') || '').toLowerCase(), lang: t.getAttribute('language') || '' }))
      .filter((t) => t.url);
    const chapters = item.getElementsByTagName('podcast:chapters')[0];
    const pub = Date.parse(ownTxt(item, 'pubDate'));
    return {
      title: ownTxt(item, 'title') || 'Untitled episode',
      guid: ownTxt(item, 'guid'),
      date: Number.isFinite(pub) ? pub : 0,
      duration: parseDuration(ownTxt(item, 'itunes:duration')),
      link: httpsOnly(ownTxt(item, 'link')),
      transcripts,
      chaptersUrl: chapters ? httpsOnly(chapters.getAttribute('url') || '') : null,
    };
  });
  return { show, episodes };
}

function parseDuration(s) {
  if (!s) return 0;
  if (/^\d+$/.test(s)) return +s;
  return s.split(':').reduce((a, p) => a * 60 + (+p || 0), 0);
}

// ---------------------------------------------------------------- transcript formats

const RANK = (t) => {
  if (/json/.test(t.type)) return 0;          // has speakers + word timings
  if (/vtt/.test(t.type)) return 1;           // usually has <v Speaker>
  if (/subrip|srt/.test(t.type)) return 2;
  if (/plain/.test(t.type)) return 3;
  if (/html/.test(t.type)) return 4;
  return 5;
};

/** cues: [{ t: seconds|null, speaker: string|null, text }] */
export function parseTranscript(text, typeHint = '') {
  const s = text.replace(/^﻿/, '');
  const head = s.trimStart().slice(0, 200);
  if (/json/.test(typeHint) || /^[{[]/.test(head)) {
    try { return fromJson(JSON.parse(s)); } catch { /* not JSON after all */ }
  }
  if (/vtt/.test(typeHint) || /^WEBVTT/.test(head)) return fromCues(s);
  if (/subrip|srt/.test(typeHint) || /^\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(head)) return fromCues(s);
  if (/html/.test(typeHint) || /^<(!doctype|html|div|p|body)/i.test(head)) {
    const doc = new DOMParser().parseFromString(s, 'text/html'); // inert
    for (const el of doc.querySelectorAll('script,style,nav,header,footer,noscript')) el.remove();
    for (const el of doc.querySelectorAll('p,div,br,li,h1,h2,h3,h4,tr')) el.append('\n');
    return fromPlain(doc.body?.textContent || '');
  }
  return fromPlain(s);
}

export const looksLikeTranscript = (text) => /^﻿?\s*WEBVTT/.test(text) || /^﻿?\s*\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(text);

function fromJson(j) {
  const segs = Array.isArray(j) ? j : j.segments;
  if (!Array.isArray(segs)) throw new Error('not a transcript');
  // Many feeds give one word per segment: rebuild sentences, breaking on speaker change or sentence end.
  const cues = [];
  let cur = null;
  for (const g of segs) {
    const body = String(g.body ?? g.text ?? '').trim();
    if (!body) continue;
    const speaker = g.speaker != null ? String(g.speaker) : null;
    const t = Number.isFinite(+g.startTime) ? +g.startTime : null;
    if (!cur || speaker !== cur.speaker || (/[.!?]["”’)]?$/.test(cur.text) && cur.text.length > 160)) {
      cur = { t, speaker, text: body };
      cues.push(cur);
    } else cur.text += ' ' + body;
  }
  return cues;
}

const TS = /(\d{1,2}:)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const toSec = (m) => (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);

function fromCues(s) {
  const cues = [];
  for (const block of s.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim());
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const m = lines[ti].match(TS);
    let body = lines.slice(ti + 1).join(' ').trim();
    if (!body) continue;
    let speaker = null;
    const v = body.match(/^<v(?:\.[\w.-]+)?\s+([^>]+)>/i);
    if (v) speaker = v[1].trim();
    body = body.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').trim();
    if (!speaker) {
      const n = body.match(/^([A-Z][\w.' -]{0,30}):\s+(.+)$/);
      if (n) { speaker = n[1]; body = n[2]; }
    }
    if (body) cues.push({ t: m ? toSec(m) : null, speaker, text: body });
  }
  return cues;
}

function fromPlain(s) {
  const cues = [];
  for (const raw of s.replace(/\r/g, '').split(/\n+/)) {
    let line = raw.trim();
    if (!line) continue;
    let t = null, speaker = null;
    const ts = line.match(/^\[?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\]?\s*/);
    if (ts) { t = ts[1].split(':').reduce((a, p) => a * 60 + +p, 0); line = line.slice(ts[0].length); }
    const n = line.match(/^([A-Z][\w.' -]{0,30}?)(?:\s*\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?)?:\s+(.+)$/);
    if (n) { speaker = n[1].trim(); if (n[2] && t == null) t = n[2].split(':').reduce((a, p) => a * 60 + +p, 0); line = n[3]; }
    if (line) cues.push({ t, speaker, text: line });
  }
  return cues;
}

// ---------------------------------------------------------------- cues → book

const clock = (sec) => {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s).padStart(2, '0');
};

function speakerNamer(cues) {
  // "SPEAKER_00" / "spk_1" style labels → "Speaker 1", "Speaker 2" in order of appearance.
  const map = new Map();
  return (raw) => {
    if (!raw || /^(unknown|unk|none|null)$/i.test(raw.trim())) return null;
    if (!/^(speaker|spk|s)[\s_-]*\d+$/i.test(raw)) return raw;
    if (!map.has(raw)) map.set(raw, `Speaker ${map.size + 1}`);
    return map.get(raw);
  };
}

/** Merge cues into speaker turns, then split long turns into readable paragraphs. */
function toTurns(cues) {
  const name = speakerNamer(cues);
  const turns = [];
  let cur = null;
  for (const c of cues) {
    const sp = name(c.speaker);
    const longGap = cur && c.t != null && cur.end != null && c.t - cur.end > 4;
    const tooLong = cur && !sp && cur.text.length > 700 && /[.!?]["”’)]?$/.test(cur.text);
    const bigGap = longGap && c.t - cur.end > 30;
    if (!cur || sp !== cur.speaker || bigGap || (!sp && (longGap || tooLong))) {
      cur = { speaker: sp, t: c.t, end: c.t, text: c.text };
      turns.push(cur);
    } else {
      cur.text += (/[-–—]$/.test(cur.text) ? '' : ' ') + c.text;
      if (c.t != null) cur.end = c.t;
    }
  }
  return turns;
}

function paragraphs(text) {
  const sentences = text.match(/[^.!?]+[.!?]+["”’)]*\s*|[^.!?]+$/g) || [text];
  const out = [];
  let p = '';
  for (const s of sentences) {
    p += s;
    if (p.length > 650) { out.push(p.trim()); p = ''; }
  }
  if (p.trim()) out.push(p.trim());
  return out;
}

function turnHtml(turn) {
  const paras = paragraphs(turn.text);
  const label = [
    turn.speaker ? `<strong>${escapeHtml(turn.speaker)}</strong>` : '',
    turn.t != null ? `<small>${clock(turn.t)}</small>` : '',
  ].filter(Boolean).join(' ');
  return paras.map((p, i) => `<p>${i === 0 && label ? label + '<br>' : ''}${escapeHtml(p)}</p>`).join('');
}

function buildChapters(turns, chapterMarks) {
  const timed = turns.length && turns.every((t) => t.t != null);
  const groups = [];
  if (timed && chapterMarks?.length > 1) {
    // The show's own chapter markers.
    let mi = -1;
    for (const t of turns) {
      while (mi + 1 < chapterMarks.length && t.t >= chapterMarks[mi + 1].t - 1) { mi++; groups.push({ title: chapterMarks[mi].title, turns: [] }); }
      if (!groups.length) groups.push({ title: 'Opening', turns: [] });
      groups[groups.length - 1].turns.push(t);
    }
  } else if (timed) {
    let next = 0;
    for (const t of turns) {
      if (t.t >= next || !groups.length) {
        groups.push({ title: `Part ${groups.length + 1} · ${clock(t.t)}`, turns: [] });
        next = (Math.floor(t.t / PART_SECONDS) + 1) * PART_SECONDS;
      }
      groups[groups.length - 1].turns.push(t);
    }
  } else {
    let words = Infinity;
    for (const t of turns) {
      if (words > 2500) { groups.push({ title: `Part ${groups.length + 1}`, turns: [] }); words = 0; }
      groups[groups.length - 1].turns.push(t);
      words += t.text.split(/\s+/).length;
    }
  }
  return groups.filter((g) => g.turns.length);
}

/** Build and save a book from transcript text. */
export async function bookFromTranscript(text, { title, author = '', typeHint = '', intro = '', chapterMarks = null, source = 'Transcript', url } = {}) {
  const cues = parseTranscript(text, typeHint);
  if (!cues.length || cues.reduce((n, c) => n + c.text.length, 0) < 40) throw new Error('That transcript was empty.');
  const turns = toTurns(cues);
  const groups = buildChapters(turns, chapterMarks);
  const chapters = groups.map((g, i) => ({
    title: g.title,
    html: (i === 0 ? intro : '') + `<h2 id="f-p${i}">${escapeHtml(g.title)}</h2>` + g.turns.map(turnHtml).join(''),
  }));
  const toc = chapters.map((c, ch) => ({ title: c.title, level: 0, ch, anchor: null }));
  return save({ title: title || 'Transcript', author, chapters, toc, kind: 'podcast' }, source, url);
}

async function loadChapterMarks(url, signal) {
  if (!url) return null;
  try {
    const j = await get(url, signal, { as: 'json', limit: 2 * 1024 * 1024 });
    const marks = (j.chapters || []).filter((c) => c.title && Number.isFinite(+c.startTime) && c.toc !== false)
      .map((c) => ({ t: +c.startTime, title: String(c.title).slice(0, 120) }))
      .sort((a, b) => a.t - b.t);
    return marks.length > 1 ? marks : null;
  } catch { return null; }
}

/** Fetch an episode's transcript and save it as a book. */
export async function importEpisode(show, ep, ui) {
  if (!ep.transcripts.length) throw new Error('This episode has no published transcript.');
  const options = [...ep.transcripts].sort((a, b) => RANK(a) - RANK(b));
  let text = null, used = null, blocked = null;
  for (const [i, t] of options.entries()) {
    checkAbort(ui.signal);
    ui.progress('Downloading the transcript', 0.1 + i * 0.1);
    try { text = await get(t.url, ui.signal, { limit: 20 * 1024 * 1024 }); used = t; break; } catch (e) {
      if (e?.name === 'AbortError') throw e;
      if (e.cors) blocked = blocked || options.find((o) => /html|plain/.test(o.type)) || t;
    }
  }
  if (!text) {
    const err = new Error(`${show.title} publishes a transcript, but its server doesn’t let other apps download it. Open the transcript page, select all the text and copy it, then use “Paste text” in Folio.`);
    err.openUrl = blocked?.url || options[0].url;
    throw err;
  }
  ui.progress('Formatting the transcript', 0.6);
  const chapterMarks = await loadChapterMarks(ep.chaptersUrl, ui.signal);
  const meta = [show.title, ep.date ? new Date(ep.date).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '', ep.duration ? clock(ep.duration) : '']
    .filter(Boolean).map(escapeHtml).join(' · ');
  const intro = `<h1 id="f-title">${escapeHtml(ep.title)}</h1><p><em>${meta}</em></p>`;
  return bookFromTranscript(text, {
    title: ep.title, author: show.title, typeHint: used.type, intro, chapterMarks,
    source: show.title, url: ep.link || used.url,
  });
}

export { clock };
