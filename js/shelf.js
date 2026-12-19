// The home screen bookcase: books stand upright as spines on wooden shelves.
// Spine width follows the book's length, height and style vary per book, and leftover
// shelf space gets a plant, a candle or a jar of fireflies.
import { h } from './util.js';

const LEATHER = ['#6e1f23', '#24452f', '#1f3150', '#6a4a1c', '#4a2742', '#2d4a4a', '#5a3320', '#3c2a52', '#7a2f1f', '#283b2a'];
const STYLES = ['bands', 'label', 'ribs'];

/** Small stable random numbers from a book's id, so a book always looks the same. */
function rand(seed, n) {
  let x = 2166136261;
  for (let i = 0; i < seed.length; i++) x = Math.imul(x ^ seed.charCodeAt(i), 16777619);
  x = Math.imul(x ^ (n * 374761393), 668265263);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

export function spineColor(b) {
  return LEATHER[Math.floor(rand(b.id, 1) * LEATHER.length)];
}

function spineSize(b, shelfH) {
  const words = b.totalWords || 20000;
  const thick = Math.max(0, Math.min(2.4, Math.log10(words + 1) - 3.1)); // ~1k words → 0, ~250k → 2.4
  const w = Math.round(24 + thick * 10 + rand(b.id, 2) * 6);
  const hgt = Math.round(shelfH * (0.72 + rand(b.id, 3) * 0.24));
  return { w, h: hgt };
}

function spine(b, size, onPick) {
  const pct = Math.round((b.progress?.pct || 0) * 100);
  const el = h('button', {
    class: `spine sp-${STYLES[Math.floor(rand(b.id, 4) * STYLES.length)]}`,
    'aria-label': `${b.title}${b.author ? ', ' + b.author : ''}${pct ? `, ${pct}% read` : ''}`,
    onclick: () => onPick(b, el),
  },
  h('span', { class: 'sp-title' }, b.title),
  b.author && size.h > 120 ? h('span', { class: 'sp-author' }, b.author.split(/[,&;]| and /)[0].trim().split(' ').pop()) : null,
  pct > 0 && pct < 100 ? h('i', { class: 'sp-ribbon' }) : null);
  el.style.setProperty('--w', size.w + 'px');
  el.style.setProperty('--h', size.h + 'px');
  el.style.setProperty('--c', spineColor(b));
  // Fit the title: wide spines can take two lines, long titles get a smaller size.
  const room = size.h * 0.7;
  const lines = size.w >= 36 && b.title.length * 6.4 > room ? 2 : 1;
  if (lines === 2) el.classList.add('wrap');
  const fs = Math.max(9, Math.min(13, (room * lines) / (b.title.length * 0.56)));
  el.style.setProperty('--fs', fs.toFixed(1) + 'px');
  return el;
}

const DECOR = [
  { kind: 'plant', w: 58 },
  { kind: 'candle', w: 34 },
  { kind: 'jar', w: 42 },
];

function decor(kind) {
  if (kind === 'candle') return h('span', { class: 'dc dc-candle', 'aria-hidden': 'true' }, h('i', { class: 'flame' }));
  if (kind === 'jar') return h('span', { class: 'dc dc-jar', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  return h('span', { class: 'dc dc-plant', 'aria-hidden': 'true' });
}

/**
 * Lay the books out on shelves inside `container`.
 * onPick(book, spineEl) is called when a spine is tapped.
 */
export function renderShelves(container, books, onPick) {
  const width = container.clientWidth;
  const shelfH = width >= 600 ? 190 : 150;
  const usable = width - 20; // shelf side padding
  const gap = 3;
  const rows = [];
  let row = [], used = 0;
  for (const b of books) {
    const size = spineSize(b, shelfH);
    if (row.length && used + size.w > usable) { rows.push({ items: row, used }); row = []; used = 0; }
    row.push({ b, size });
    used += size.w + gap;
  }
  if (row.length) rows.push({ items: row, used });
  while (rows.length < 3) rows.push({ items: [], used: 0 });

  container.style.setProperty('--shelf-h', shelfH + 'px');
  const out = [];
  rows.forEach((r, i) => {
    const shelf = h('div', { class: 'shelf' });
    for (const { b, size } of r.items) shelf.append(spine(b, size, onPick));
    let free = usable - r.used;
    // Fill the gap at the end of a shelf with something living.
    const order = [DECOR[i % 3], DECOR[(i + 1) % 3], DECOR[(i + 2) % 3]];
    const fill = [];
    for (const d of order) {
      if (free >= d.w + 6 && fill.length < (r.items.length ? 1 : 2)) { fill.push(d.kind); free -= d.w + 6; }
    }
    // A book with room beside it leans over.
    if (r.items.length >= 3 && free >= 14 && !fill.length) shelf.lastChild.classList.add('lean');
    if (fill.length) {
      const spacer = h('span', { class: 'shelf-gap' });
      shelf.append(spacer, ...fill.map(decor));
    }
    out.push(shelf);
  });
  container.replaceChildren(...out);
}
