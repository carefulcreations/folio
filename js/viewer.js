// Full-screen picture viewer: pinch or double-tap to zoom, drag to pan, tap or ✕ (or Back) to close.
import { h, icon } from './util.js';

let open = null;

export function viewImage(src) {
  if (open) return;
  const img = h('img', { src, alt: '', draggable: 'false' });
  const close = h('button', { class: 'iv-close icon-btn', 'aria-label': 'Close picture' }, icon('x'));
  const root = h('div', { class: 'iv', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Picture' }, img, close);
  document.body.append(root);
  requestAnimationFrame(() => root.classList.add('on'));

  let scale = 1, tx = 0, ty = 0;
  const apply = (anim = false) => {
    img.style.transition = anim ? 'transform .2s ease-out' : 'none';
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  };
  const clamp = () => {
    scale = Math.min(6, Math.max(1, scale));
    const r = img.getBoundingClientRect();
    const w = (r.width / (scale || 1)) * scale, hgt = (r.height / (scale || 1)) * scale;
    const mx = Math.max(0, (w - innerWidth) / 2), my = Math.max(0, (hgt - innerHeight) / 2);
    if (scale === 1) { tx = 0; ty = 0; } else { tx = Math.max(-mx, Math.min(mx, tx)); ty = Math.max(-my, Math.min(my, ty)); }
  };

  const pts = new Map();
  let start = null, moved = false, lastTap = 0;
  root.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.iv-close')) return;
    root.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = false;
    start = snapshot();
  });
  const snapshot = () => {
    const p = [...pts.values()];
    const c = p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : p[0];
    const d = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
    return { c, d, scale, tx, ty, n: p.length };
  };
  root.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = snapshot();
    if (now.n !== start.n) { start = now; return; }
    const dx = now.c.x - start.c.x, dy = now.c.y - start.c.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
    if (now.n > 1 && start.d) {
      const k = now.d / start.d;
      scale = Math.min(6, Math.max(0.8, start.scale * k));
      // keep the point between the fingers under the fingers
      const cx = start.c.x - innerWidth / 2, cy = start.c.y - innerHeight / 2;
      tx = cx - (cx - start.tx) * (scale / start.scale) + dx;
      ty = cy - (cy - start.ty) * (scale / start.scale) + dy;
    } else if (scale > 1) {
      tx = start.tx + dx;
      ty = start.ty + dy;
    }
    apply();
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size) { start = snapshot(); return; }
    clamp();
    apply(true);
    if (moved) return;
    const t = Date.now();
    if (t - lastTap < 300) { // double tap: zoom in where tapped / back out
      lastTap = 0;
      clearTimeout(tapTimer);
      if (scale > 1) { scale = 1; tx = ty = 0; } else {
        scale = 2.5;
        tx = -(e.clientX - innerWidth / 2) * 1.5;
        ty = -(e.clientY - innerHeight / 2) * 1.5;
        clamp();
      }
      apply(true);
      return;
    }
    lastTap = t;
    tapTimer = setTimeout(() => { if (scale === 1) done(); }, 300);
  };
  let tapTimer = 0;
  root.addEventListener('pointerup', up);
  root.addEventListener('pointercancel', up);
  root.addEventListener('wheel', (e) => { e.preventDefault(); scale *= e.deltaY < 0 ? 1.15 : 1 / 1.15; clamp(); apply(); }, { passive: false });
  close.addEventListener('click', () => done());

  const onKey = (e) => { if (e.key === 'Escape') done(); };
  addEventListener('keydown', onKey);
  // Back button / swipe-back closes the picture rather than the book.
  history.pushState({ ...(history.state || {}), view: 'image' }, '');
  const onPop = () => done(true);
  addEventListener('popstate', onPop, { once: true });

  function done(fromPop = false) {
    if (!open) return;
    open = null;
    clearTimeout(tapTimer);
    removeEventListener('keydown', onKey);
    removeEventListener('popstate', onPop);
    if (!fromPop && history.state?.view === 'image') history.back();
    root.classList.remove('on');
    setTimeout(() => root.remove(), 200);
  }
  open = { done };
}

export const imageOpen = () => !!open;
