// Bottom sheets / dialogs, wired into browser history so the Android back gesture closes them.
import { $ } from './util.js';

const stack = []; // [{id, onClose}]
const scrim = () => $('#scrim');

export function openSheet(id, { onClose, modal = false } = {}) {
  const el = document.getElementById(id);
  if (stack.some((s) => s.id === id)) return el;
  stack.push({ id, onClose, modal });
  el.hidden = false;
  el.style.zIndex = String(100 + stack.length * 2);
  scrim().hidden = false;
  scrim().style.zIndex = String(99 + stack.length * 2);
  scrim().dataset.modal = modal ? '1' : '';
  requestAnimationFrame(() => { el.classList.add('open'); scrim().classList.add('open'); });
  history.pushState({ ...(history.state || {}), sheet: id, depth: stack.length }, '');
  return el;
}

function hide(entry, reason) {
  const el = document.getElementById(entry.id);
  el.classList.remove('open');
  setTimeout(() => { if (!stack.some((s) => s.id === entry.id)) el.hidden = true; }, 260);
  if (stack.length) {
    scrim().style.zIndex = String(99 + stack.length * 2);
    scrim().dataset.modal = stack[stack.length - 1].modal ? '1' : '';
  } else {
    scrim().classList.remove('open');
    setTimeout(() => { if (!stack.length) scrim().hidden = true; }, 260);
  }
  entry.onClose?.(reason);
}

/** Close the top sheet (or a given one) from the UI. */
export function closeSheet(id, reason = 'ui') {
  const idx = id ? stack.findIndex((s) => s.id === id) : stack.length - 1;
  if (idx < 0) return;
  const [entry] = stack.splice(idx, 1);
  hide(entry, reason);
  if (history.state?.sheet === entry.id) {
    ignorePop++;
    history.back();
  }
}

let ignorePop = 0;
/** Returns true if the popstate was consumed by a sheet. */
export function handlePop() {
  if (ignorePop) { ignorePop--; return true; }
  if (!stack.length) return false;
  const top = stack[stack.length - 1];
  if (history.state?.sheet === top.id) return true;
  stack.pop();
  hide(top, 'back');
  return true;
}

export const sheetOpen = (id) => (id ? stack.some((s) => s.id === id) : stack.length > 0);

export function initSheets() {
  scrim().addEventListener('click', () => {
    const top = stack[stack.length - 1];
    if (top && !top.modal) closeSheet();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && stack.length && !stack[stack.length - 1].modal) { e.preventDefault(); closeSheet(); }
  });
  // Drag the grab handle down to dismiss.
  document.addEventListener('pointerdown', (e) => {
    const grab = e.target.closest?.('.grab');
    if (!grab) return;
    const sheet = grab.closest('.sheet');
    const y0 = e.clientY;
    let dy = 0;
    const move = (ev) => { dy = Math.max(0, ev.clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      sheet.style.transform = '';
      if (dy > 80) closeSheet(sheet.id);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
}

// ---- Simple promise dialogs
export function confirmDialog(title, msg, okLabel = 'OK', { danger = false } = {}) {
  return new Promise((resolve) => {
    $('#confirm-title').textContent = title;
    $('#confirm-msg').textContent = msg;
    const yes = $('#confirm-yes');
    yes.textContent = okLabel;
    yes.classList.toggle('danger', danger);
    let answered = false;
    const done = (v) => { if (answered) return; answered = true; resolve(v); };
    openSheet('sheet-confirm', { modal: true, onClose: () => done(false) });
    yes.onclick = () => { done(true); closeSheet('sheet-confirm'); };
    $('#confirm-no').onclick = () => closeSheet('sheet-confirm');
  });
}

/** Text input dialog. Resolves to string, null (cancel) or {delete:true}. */
export function inputDialog(title, { value = '', quote = '', placeholder = '', allowDelete = false, multiline = true } = {}) {
  return new Promise((resolve) => {
    $('#input-title').textContent = title;
    const q = $('#input-quote');
    q.hidden = !quote;
    q.textContent = quote;
    const ta = $('#input-text');
    ta.value = value;
    ta.placeholder = placeholder;
    ta.classList.toggle('one', !multiline);
    const del = $('#input-delete');
    del.hidden = !allowDelete;
    let answered = false;
    const done = (v) => { if (answered) return; answered = true; resolve(v); };
    openSheet('sheet-input', { onClose: () => done(null) });
    setTimeout(() => ta.focus(), 250);
    $('#input-yes').onclick = () => { done(ta.value); closeSheet('sheet-input'); };
    $('#input-no').onclick = () => closeSheet('sheet-input');
    del.onclick = () => { done({ delete: true }); closeSheet('sheet-input'); };
    ta.onkeydown = (e) => { if (!multiline && e.key === 'Enter') { e.preventDefault(); $('#input-yes').click(); } };
  });
}
