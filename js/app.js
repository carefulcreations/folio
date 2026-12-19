import { $, h, toast, fmtDate, fmtBytes, isIOS, isStandalone } from './util.js';
import { getAllBooks, getBook, putBook, deleteBook, getContent, addBook } from './db.js';
import { settings, applyTheme } from './settings.js';
import { initSheets, openSheet, closeSheet, handlePop, confirmDialog, inputDialog } from './sheets.js';
import { initReader, openReader, closeReader, readerOpen, themeSwatches } from './reader.js';
import { renderShelves, spineColor } from './shelf.js';

let installEvent = null;

// ------------------------------------------------------------------ library

let shelfBooks = [];

async function renderLibrary() {
  const books = await getAllBooks().catch(() => []);
  $('#empty').hidden = books.length > 0;
  $('#sort').value = settings.sort;

  const sorters = {
    recent: (a, b) => (b.lastOpened || b.addedAt) - (a.lastOpened || a.addedAt),
    title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
    added: (a, b) => b.addedAt - a.addedAt,
    progress: (a, b) => (b.progress?.pct || 0) - (a.progress?.pct || 0),
  };
  books.sort(sorters[settings.sort] || sorters.recent);
  shelfBooks = books;

  // Continue reading: a brass plaque on the bookcase, most recently opened unfinished book.
  const last = [...books].filter((b) => b.lastOpened && (b.progress?.pct || 0) < 0.995).sort((a, b) => b.lastOpened - a.lastOpened)[0];
  const plaque = $('#plaque');
  plaque.hidden = !last;
  if (last) {
    const pct = Math.round((last.progress?.pct || 0) * 100);
    plaque.replaceChildren(h('small', {}, 'Continue'), h('span', {}, last.title), h('small', {}, `${pct}%`));
    plaque.setAttribute('aria-label', `Continue reading ${last.title}, ${pct}% read`);
    plaque.onclick = () => open(last.id);
  }
  layoutShelves();
}

function layoutShelves() {
  renderShelves($('#shelves'), shelfBooks, pickBook);
}

// Tapping a spine slides the book out of the shelf, then its card pops up.
async function pickBook(b, el) {
  if (el.classList.contains('out')) return;
  el.classList.add('out');
  await new Promise((r) => setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280));
  bookMenu(b.id, el);
}

const kindLabel = (k) => ({ pdf: 'PDF', epub: 'EPUB', web: 'Web article', html: 'Web page', text: 'Text', podcast: 'Podcast' }[k] || 'Document');

function progressBar(pct) {
  const bar = h('span', { class: 'prog', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', { class: 'prog-in' }));
  bar.firstChild.style.width = pct + '%';
  return bar;
}

async function open(id) {
  await openReader(id, { onClose: renderLibrary });
}

async function bookMenu(id, spineEl) {
  const b = await getBook(id);
  if (!b) { spineEl?.classList.remove('out'); return; }
  const pct = Math.round((b.progress?.pct || 0) * 100);
  const words = b.totalWords || 0;
  const hours = words / (settings.wpm || 230) / 60;
  $('#book-title').textContent = b.title;
  const coverEl = $('#pop-cover');
  coverEl.style.setProperty('--c', spineColor(b));
  coverEl.replaceChildren(...[h('span', {}, b.title), b.author ? h('small', {}, b.author) : null].filter(Boolean));
  $('#book-meta').textContent = [
    b.author,
    kindLabel(b.kind),
    `about ${hours < 1 ? Math.max(1, Math.round(hours * 60)) + ' min' : hours.toFixed(1) + ' h'} of reading`,
    `added ${fmtDate(b.addedAt)}`,
  ].filter(Boolean).join(' · ');
  const prog = $('#pop-prog');
  prog.replaceChildren();
  if (pct > 0) prog.append(progressBar(pct), h('span', {}, `${pct}% read`));
  $('#pop-read').textContent = pct > 0 && pct < 100 ? 'Continue reading' : 'Read';
  openSheet('sheet-book', { onClose: () => spineEl?.classList.remove('out') });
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
    else {
      console.error(e);
      await confirmDialog('Couldn’t make a book from that', e?.message || String(e), 'OK');
    }
  } finally {
    busy = false;
  }
}

const importer = () => import('./import.js');

async function addFiles(files) {
  const list = [...files];
  if (!list.length) return;
  const { importFile } = await importer();
  for (const f of list) await runImport(`Opening ${f.name}`, (ui) => importFile(f, ui));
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

// ------------------------------------------------------------------ boot

function wire() {
  document.addEventListener('click', (e) => {
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (!act) return;
    if (act === 'add') $('#file-input').click();
  });
  $('#file-input').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; addFiles(f); };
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

  let rz;
  addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (!readerOpen()) layoutShelves(); }, 150); });
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
  addEventListener('popstate', () => {
    if (handlePop()) return;
    if (readerOpen() && history.state?.view !== 'reader') closeReader(true);
  });

  // Drag & drop on desktop
  addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
}

async function boot() {
  applyTheme();
  initSheets();
  initReader();
  wire();
  await renderLibrary();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }
}

boot();
