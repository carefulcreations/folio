import { $, $$, h, icon, toast, fmtDate, fmtBytes, isIOS, isStandalone } from './util.js';
import { getAllBooks, getBook, putBook, deleteBook, getContent, addBook, takeInbox } from './db.js';
import { settings, applyTheme } from './settings.js';
import { initSheets, openSheet, closeSheet, handlePop, confirmDialog, inputDialog, sheetOpen } from './sheets.js';
import { initReader, openReader, closeReader, readerOpen, themeSwatches } from './reader.js';

let installEvent = null;

// ------------------------------------------------------------------ library

async function renderLibrary() {
  const books = await getAllBooks().catch(() => []);
  const grid = $('#books');
  grid.replaceChildren();
  $('#empty').hidden = books.length > 0;
  $('#lib-bar').hidden = books.length === 0;
  $('#sort').value = settings.sort;

  const sorters = {
    recent: (a, b) => (b.lastOpened || b.addedAt) - (a.lastOpened || a.addedAt),
    title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
    added: (a, b) => b.addedAt - a.addedAt,
    progress: (a, b) => (b.progress?.pct || 0) - (a.progress?.pct || 0),
  };
  books.sort(sorters[settings.sort] || sorters.recent);

  // Continue reading: most recently opened, unfinished
  const last = [...books].filter((b) => b.lastOpened).sort((a, b) => b.lastOpened - a.lastOpened)[0];
  const cont = $('#continue');
  cont.replaceChildren();
  cont.hidden = !last;
  if (last) {
    const pct = Math.round((last.progress?.pct || 0) * 100);
    const chTitle = last.chapters[last.progress?.ch || 0]?.title || '';
    cont.append(h('button', { class: 'cont-card', onclick: () => open(last.id) },
      cover(last, 'cont-cover'),
      h('div', { class: 'cont-info' },
        h('span', { class: 'eyebrow' }, 'Continue reading'),
        h('strong', { class: 'cont-title' }, last.title),
        last.author ? h('span', { class: 'cont-author' }, last.author) : null,
        h('span', { class: 'cont-ch' }, chTitle),
        progressBar(pct),
        h('span', { class: 'cont-pct' }, `${pct}% read`))));
  }

  for (const b of books) {
    const pct = Math.round((b.progress?.pct || 0) * 100);
    let pressTimer;
    const card = h('div', { class: 'book' },
      h('button', { class: 'book-open', 'aria-label': `Open ${b.title}`, onclick: () => open(b.id) },
        cover(b),
        h('span', { class: 'book-title' }, b.title),
        h('span', { class: 'book-sub' }, b.author || kindLabel(b.kind)),
        progressBar(pct, true)),
      h('button', { class: 'book-more icon-btn sm', 'aria-label': `More options for ${b.title}`, onclick: () => bookMenu(b.id) }, icon('dots')));
    // long-press = menu
    card.addEventListener('pointerdown', () => { pressTimer = setTimeout(() => { pressTimer = 'fired'; bookMenu(b.id); }, 550); });
    card.addEventListener('pointerup', (e) => { if (pressTimer === 'fired') e.preventDefault(); clearTimeout(pressTimer); });
    card.addEventListener('pointerleave', () => clearTimeout(pressTimer));
    card.addEventListener('pointercancel', () => clearTimeout(pressTimer));
    card.addEventListener('click', (e) => { if (pressTimer === 'fired') { e.stopPropagation(); e.preventDefault(); pressTimer = null; } }, true);
    card.addEventListener('contextmenu', (e) => e.preventDefault());
    grid.append(card);
  }
}

const kindLabel = (k) => ({ pdf: 'PDF', epub: 'EPUB', web: 'Web article', html: 'Web page', text: 'Text', podcast: 'Podcast' }[k] || 'Document');

function progressBar(pct, slim = false) {
  const bar = h('span', { class: 'prog' + (slim ? ' slim' : ''), role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', { class: 'prog-in' }));
  bar.firstChild.style.width = pct + '%';
  return bar;
}

// Every book gets a typeset cover in the app's palette (no shrunken page scans),
// so the shelf looks like one set. The style is picked from the title's hash.
function cover(b, cls = 'cover') {
  const style = Math.floor(((b.hue ?? 30) % 360) / 90); // 0..3
  return h('span', { class: `${cls} gen cv-${style}` },
    h('span', { class: 'gen-title' }, b.title),
    h('span', { class: 'gen-rule' }),
    b.author ? h('span', { class: 'gen-author' }, b.author) : null);
}

async function open(id) {
  await openReader(id, { onClose: renderLibrary });
}

async function bookMenu(id) {
  const b = await getBook(id);
  if (!b) return;
  $('#book-title').textContent = b.title;
  const words = b.totalWords || 0;
  const hours = words / (settings.wpm || 230) / 60;
  $('#book-meta').textContent = [
    kindLabel(b.kind),
    `${words.toLocaleString()} words (about ${hours < 1 ? Math.max(1, Math.round(hours * 60)) + ' min' : hours.toFixed(1) + ' h'})`,
    `${b.chapters.length} section${b.chapters.length === 1 ? '' : 's'}`,
    `Added ${fmtDate(b.addedAt)}`,
    b.source ? `From ${b.source.length > 70 ? b.source.slice(0, 70) + '…' : b.source}` : '',
  ].filter(Boolean).join(' · ');
  openSheet('sheet-book');
  $('#sheet-book').onclick = async (e) => {
    const act = e.target.closest('[data-book]')?.dataset.book;
    if (!act) return;
    closeSheet('sheet-book');
    if (act === 'open') open(id);
    if (act === 'rename') {
      const t = await inputDialog('Rename', { value: b.title, multiline: false });
      if (typeof t === 'string' && t.trim()) { b.title = t.trim().slice(0, 200); await putBook(b); renderLibrary(); }
    }
    if (act === 'restart') { b.progress = { ch: 0, off: 0, pct: 0 }; await putBook(b); renderLibrary(); toast('Back to the beginning'); }
    if (act === 'delete') {
      const ok = await confirmDialog('Delete this book?', `“${b.title}” and its bookmarks and highlights will be removed from this device. This can’t be undone.`, 'Delete', { danger: true });
      if (ok) { await deleteBook(id); renderLibrary(); toast('Deleted'); }
    }
  };
}

// ------------------------------------------------------------------ import runner

let busy = false;
async function runImport(label, fn) {
  if (busy) { toast('Already importing — one moment'); return; }
  busy = true;
  const ctl = new AbortController();
  $('#prog-title').textContent = label;
  $('#prog-label').textContent = 'Starting…';
  $('#prog-fill').style.width = '0%';
  openSheet('sheet-progress', { modal: true, onClose: (reason) => { if (reason !== 'done') ctl.abort(); } });
  $('#prog-cancel').onclick = () => closeSheet('sheet-progress', 'cancel');
  const ui = {
    signal: ctl.signal,
    progress: (text, frac) => {
      $('#prog-label').textContent = text;
      if (frac != null) $('#prog-fill').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
    },
    confirm: (title, msg, ok) => confirmDialog(title, msg, ok),
  };
  try {
    const meta = await fn(ui);
    ui.progress('Done', 1);
    closeSheet('sheet-progress', 'done');
    await renderLibrary();
    toast(`Added “${meta.title}”`);
    setTimeout(() => open(meta.id), 250);
  } catch (e) {
    closeSheet('sheet-progress', 'done');
    if (e?.name === 'AbortError' || ctl.signal.aborted) toast('Cancelled');
    else if (e?.podcastFeed) openPodcast(e.podcastFeed);
    else if (e?.openUrl) {
      if (await confirmDialog('Transcript can’t be downloaded', e.message, 'Open transcript page')) window.open(e.openUrl, '_blank', 'noopener,noreferrer');
    } else {
      console.error(e);
      await confirmDialog('Couldn’t make a book from that', e?.message || String(e), 'OK');
    }
  } finally {
    busy = false;
  }
}

const importer = () => import('./import.js');

async function addFromUrl(url) {
  if (!url.trim()) return;
  closeSheet('sheet-add');
  if (/podcasts\.apple\.com\//i.test(url)) { openPodcast(url); return; }
  const { importUrl } = await importer();
  runImport('Getting your link', (ui) => importUrl(url, ui));
}

async function addFiles(files) {
  const list = [...files];
  if (!list.length) return;
  const { importFile, importImages } = await importer();
  const images = list.filter((f) => f.type.startsWith('image/'));
  const others = list.filter((f) => !f.type.startsWith('image/'));
  for (const f of others) await runImport(`Opening ${f.name}`, (ui) => importFile(f, ui));
  if (images.length) {
    const name = images.length === 1 ? images[0].name.replace(/\.[^.]+$/, '') : `Scanned pages ${new Date().toLocaleDateString()}`;
    await runImport(images.length > 1 ? `Reading ${images.length} photos` : 'Reading your photo', (ui) => importImages(images, /^(IMG|PXL|DSC|image)[-_ ]?\d/i.test(name) ? null : name, ui));
  }
}

async function addText(text, title) {
  const { importText } = await importer();
  runImport('Making your book', (ui) => importText(text, title || null, ui));
}

// ------------------------------------------------------------------ podcasts

let podCtl = null;
function openPodcast(prefill = '') {
  closeSheet('sheet-add');
  if (!sheetOpen('sheet-podcast')) openSheet('sheet-podcast', { onClose: () => podCtl?.abort() });
  $('#pod-input').value = prefill;
  $('#pod-list').replaceChildren();
  $('#pod-status').textContent = 'In Apple Podcasts, tap ••• on an episode, choose Share → Copy Link, and paste it here. Works when the show publishes a transcript in its feed.';
  if (prefill) findPodcast(prefill);
}

async function findPodcast(q) {
  q = q.trim();
  if (!q) return;
  podCtl?.abort();
  const ctl = (podCtl = new AbortController());
  const status = $('#pod-status'), list = $('#pod-list');
  const pod = await import('./podcast.js');
  list.replaceChildren();
  try {
    if (!/^https?:\/\/|^[\w-]+(\.[\w-]+)+\//i.test(q)) {
      status.textContent = 'Searching…';
      const shows = await pod.searchShows(q, ctl.signal);
      if (ctl.signal.aborted) return;
      status.textContent = shows.length ? 'Pick the show:' : 'No shows found. Try another name, or paste a link.';
      list.append(...shows.map((sh) => h('button', { class: 'pod-item', onclick: () => showEpisodes(sh.feedUrl) },
        h('b', {}, sh.title), h('small', {}, sh.author || ''))));
      return;
    }
    await showEpisodes(q, ctl);
  } catch (e) {
    if (ctl.signal.aborted) return;
    status.textContent = e?.message || String(e);
  }
}

async function showEpisodes(input, ctl) {
  if (!ctl) { podCtl?.abort(); ctl = podCtl = new AbortController(); }
  const status = $('#pod-status'), list = $('#pod-list');
  const pod = await import('./podcast.js');
  list.replaceChildren();
  status.textContent = 'Checking the show’s feed for transcripts…';
  let res;
  try { res = await pod.resolvePodcast(input, ctl.signal); } catch (e) {
    if (!ctl.signal.aborted) status.textContent = e?.message || String(e);
    return;
  }
  if (ctl.signal.aborted) return;
  const { show, episodes, focus } = res;
  const go = (ep) => { closeSheet('sheet-podcast'); runImport('Getting the transcript', (ui) => pod.importEpisode(show, ep, ui)); };
  if (focus?.transcripts.length) { go(focus); return; }
  const withT = episodes.filter((e) => e.transcripts.length).length;
  status.textContent = withT
    ? `${show.title}: ${withT} of ${episodes.length} episodes have a transcript.` + (focus ? ' The episode you linked doesn’t have one.' : '')
    : `${show.title} doesn’t publish transcripts in its feed, so there’s nothing for Folio to download. If you can copy the transcript text somewhere, use Paste text instead.`;
  if (!withT) return;
  const item = (ep) => h('button', { class: 'pod-item', disabled: !ep.transcripts.length, onclick: () => go(ep) },
    h('b', {}, ep.title),
    h('small', {}, [ep.date ? fmtDate(ep.date) : '', ep.duration ? pod.clock(ep.duration) : ''].filter(Boolean).join(' · ')),
    ep.transcripts.length ? h('span', { class: 'tag' }, 'TRANSCRIPT') : null);
  list.append(...episodes.slice(0, 300).map(item));
}

// ------------------------------------------------------------------ settings, backup, install

function openSettings() {
  openSheet('sheet-settings');
  themeSwatches($('#app-themes'));
  const it = $('#install-text');
  const ib = $('#install-btn');
  if (isStandalone()) { it.textContent = 'Folio is installed. It opens full-screen from your home screen and works offline.'; ib.hidden = true; }
  else if (installEvent) { it.textContent = 'Add Folio to your home screen to use it like an app, full-screen and offline.'; ib.hidden = false; }
  else if (isIOS()) { it.textContent = 'On iPhone/iPad: tap the Share button in Safari, then “Add to Home Screen”.'; ib.hidden = true; }
  else { it.textContent = 'Use your browser’s menu and choose “Install app” or “Add to Home screen”.'; ib.hidden = true; }

  $('#storage-text').textContent = 'Checking storage…';
  Promise.all([getAllBooks(), navigator.storage?.estimate?.() ?? null, navigator.storage?.persisted?.() ?? false]).then(([books, est, persisted]) => {
    const parts = [`${books.length} book${books.length === 1 ? '' : 's'}`];
    if (est) parts.push(`${fmtBytes(est.usage)} used`);
    parts.push(persisted ? 'protected from automatic clean-up' : 'may be cleared by the browser if space runs low; export a backup to be safe');
    $('#storage-text').textContent = parts.join(' · ');
  });
}

async function exportBackup() {
  const books = await getAllBooks();
  const out = { app: 'folio', version: 1, exported: new Date().toISOString(), books: [] };
  for (const b of books) out.books.push({ meta: b, content: await getContent(b.id) });
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const file = new File([blob], `folio-backup-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Folio backup' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = h('a', { href: URL.createObjectURL(blob), download: file.name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

async function importBackup(file) {
  const { sanitizeHtml } = await import('./sanitize.js');
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('That isn’t a Folio backup file.'); return; }
  if (data?.app !== 'folio' || !Array.isArray(data.books)) { toast('That isn’t a Folio backup file.'); return; }
  const existing = new Set((await getAllBooks()).map((b) => b.id));
  let added = 0;
  for (const { meta, content } of data.books) {
    if (!meta?.id || existing.has(meta.id) || !Array.isArray(content?.chapters)) continue;
    // Never trust a file: re-sanitize everything on the way in.
    const chapters = content.chapters.map((c) => ({ html: sanitizeHtml(String(c?.html || '')) }));
    const cleanMeta = {
      ...meta,
      id: String(meta.id).slice(0, 64),
      title: String(meta.title || 'Untitled').slice(0, 200),
      author: String(meta.author || '').slice(0, 200),
      cover: typeof meta.cover === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(meta.cover) ? meta.cover : null,
    };
    await addBook(cleanMeta, { id: cleanMeta.id, chapters });
    added++;
  }
  renderLibrary();
  toast(added ? `Restored ${added} book${added === 1 ? '' : 's'}` : 'Nothing new to restore');
}

// ------------------------------------------------------------------ share target / launch params

async function handleShared() {
  const params = new URLSearchParams(location.search);
  if (!params.has('share')) return;
  history.replaceState(null, '', location.pathname);
  const items = await takeInbox();
  for (const it of items) {
    if (it.files?.length) await addFiles(it.files);
    const text = [it.title, it.text, it.url].filter(Boolean).join('\n');
    const url = (it.url || '').trim() || (it.text || '').match(/https?:\/\/\S+/)?.[0];
    if (!it.files?.length) {
      if (url && (it.text || '').trim().length < url.length + 200) await addFromUrl(url);
      else if (text.trim()) await addText(it.text || text, it.title || null);
    }
  }
}

// ------------------------------------------------------------------ boot

function wire() {
  document.addEventListener('click', (e) => {
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (!act) return;
    if (act === 'add') { openSheet('sheet-add'); }
    if (act === 'pick-file') { closeSheet('sheet-add'); $('#file-input').click(); }
    if (act === 'pick-images') { closeSheet('sheet-add'); $('#image-input').click(); }
    if (act === 'camera') { closeSheet('sheet-add'); $('#camera-input').click(); }
    if (act === 'paste') { closeSheet('sheet-add'); openSheet('sheet-paste'); }
    if (act === 'podcast') openPodcast();
  });
  $('#pod-form').onsubmit = (e) => { e.preventDefault(); $('#pod-input').blur(); findPodcast($('#pod-input').value); };
  $('#url-form').onsubmit = (e) => { e.preventDefault(); addFromUrl($('#url-input').value); $('#url-input').value = ''; };
  for (const id of ['#file-input', '#image-input', '#camera-input']) {
    $(id).onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; addFiles(f); };
  }
  $('#paste-clip').onclick = async () => {
    try { $('#paste-text').value = await navigator.clipboard.readText(); }
    catch { toast('Clipboard access was blocked. Long-press in the box and choose Paste.'); }
  };
  $('#paste-go').onclick = () => {
    const text = $('#paste-text').value;
    if (!text.trim()) { toast('Paste some text first'); return; }
    // A bare link pasted here is more useful fetched.
    if (/^\s*https?:\/\/\S+\s*$/.test(text)) { closeSheet('sheet-paste'); addFromUrl(text.trim()); return; }
    const title = $('#paste-name').value.trim();
    closeSheet('sheet-paste');
    $('#paste-text').value = '';
    $('#paste-name').value = '';
    addText(text, title);
  };
  $('#sort').onchange = (e) => { settings.sort = e.target.value; renderLibrary(); };
  $('#btn-settings').onclick = openSettings;
  $('#backup-export').onclick = exportBackup;
  $('#backup-import').onclick = () => $('#backup-input').click();
  $('#backup-input').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); };
  $('#install-btn').onclick = async () => {
    if (!installEvent) return;
    installEvent.prompt();
    await installEvent.userChoice.catch(() => {});
    installEvent = null;
    closeSheet('sheet-settings');
  };

  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
  addEventListener('popstate', () => {
    if (handlePop()) return;
    if (readerOpen() && history.state?.view !== 'reader') closeReader(true);
  });

  // Drag & drop on desktop
  addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
  // Paste a link or text anywhere on the library screen
  addEventListener('paste', (e) => {
    if (readerOpen() || /input|textarea/i.test(document.activeElement?.tagName)) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); return; }
    const t = e.clipboardData?.getData('text') || '';
    if (/^\s*https?:\/\/\S+\s*$/.test(t)) { e.preventDefault(); addFromUrl(t); }
  });
}

async function boot() {
  applyTheme();
  initSheets();
  initReader();
  wire();
  await renderLibrary();
  handleShared();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }
}

boot();
