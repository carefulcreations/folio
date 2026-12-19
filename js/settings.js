// Reader + app preferences, persisted in localStorage.
const KEY = 'folio.settings.v1';

export const THEMES = [
  { id: 'paper', name: 'Paper', bg: '#f7f2e7', fg: '#24232a' },
  { id: 'white', name: 'White', bg: '#ffffff', fg: '#1a1a1a' },
  { id: 'sepia', name: 'Sepia', bg: '#ecdfc6', fg: '#4a3a28' },
  { id: 'eink', name: 'E-ink', bg: '#e9e9e6', fg: '#111111' },
  { id: 'night', name: 'Night', bg: '#1d1b19', fg: '#d8cfc2' },
  { id: 'black', name: 'Black', bg: '#000000', fg: '#b9b2a8' },
  { id: 'parchment', name: 'Parchment', bg: '#ead9b4', fg: '#3a2a18', font: 'garamond' },
  { id: 'glass', name: 'Glass', bg: '#050813', fg: '#67e8f9', font: 'plex' },
  { id: 'pixel', name: 'Pixel', bg: '#1d1547', fg: '#f2c14e' },
];

export const FONTS = [
  { id: 'serif', name: 'Literata', label: 'Serif', stack: '"Iowan Old Style", "Charter", "Bitstream Charter", "Sitka Text", Georgia, "Noto Serif", serif' },
  { id: 'book', name: 'Book', label: 'Book', stack: '"Palatino Linotype", Palatino, "Book Antiqua", "URW Palladio L", "Noto Serif", Georgia, serif' },
  { id: 'sans', name: 'Sans', label: 'Sans', stack: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
  { id: 'open', name: 'Open', label: 'Open', stack: 'Verdana, Tahoma, "DejaVu Sans", "Noto Sans", sans-serif' },
  { id: 'garamond', name: 'Garamond', label: 'Garamond', stack: '"EB Garamond", Garamond, "Palatino Linotype", Georgia, serif' },
  { id: 'plex', name: 'Plex', label: 'Plex', stack: '"Plex Sans", "IBM Plex Sans", system-ui, "Segoe UI", sans-serif' },
];

const DEFAULTS = {
  theme: 'paper',
  font: 'serif',
  size: 19,
  lh: 'normal',
  margin: 'normal',
  align: 'justify',
  anim: 'slide',
  wake: false,
  status: 'chapter-time',
  sort: 'recent',
  wpm: 230,
};

let cur = { ...DEFAULTS };
try { cur = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { /* corrupted: defaults */ }

const listeners = new Set();

export const settings = new Proxy(cur, {
  set(t, k, v) {
    t[k] = v;
    try { localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* storage full or blocked */ }
    for (const fn of listeners) fn(k, v);
    return true;
  },
});

export const onSettings = (fn) => listeners.add(fn);

export function applyTheme() {
  const th = THEMES.find((t) => t.id === settings.theme) || THEMES[0];
  document.documentElement.dataset.theme = th.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', th.bg);
}

export const LH = { tight: 1.35, normal: 1.55, loose: 1.8 };
export const MARGIN = { narrow: 14, normal: 24, wide: 40 };
