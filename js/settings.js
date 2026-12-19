// Reader + app preferences, persisted in localStorage.
const KEY = 'folio.settings.v1';

export const THEMES = [
  { id: 'paper', name: 'Light', bg: '#f7f2e7', fg: '#24232a' },
  { id: 'night', name: 'Dark', bg: '#1d1b19', fg: '#d8cfc2' },
];

export const FONTS = [
  { id: 'serif', name: 'Literata', label: 'Serif', stack: '"Iowan Old Style", "Charter", "Bitstream Charter", "Sitka Text", Georgia, "Noto Serif", serif' },
  { id: 'book', name: 'Book', label: 'Book', stack: '"Palatino Linotype", Palatino, "Book Antiqua", "URW Palladio L", "Noto Serif", Georgia, serif' },
  { id: 'sans', name: 'Sans', label: 'Sans', stack: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
  { id: 'open', name: 'Open', label: 'Open', stack: 'Verdana, Tahoma, "DejaVu Sans", "Noto Sans", sans-serif' },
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
// Older versions had more themes and fonts: fold them into Light/Dark and the standard fonts.
if (!THEMES.some((t) => t.id === cur.theme)) cur.theme = /^(black|glass|pixel)$/.test(cur.theme) ? 'night' : 'paper';
if (!FONTS.some((f) => f.id === cur.font)) cur.font = cur.font === 'plex' ? 'sans' : 'serif';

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
