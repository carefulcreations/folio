// Folio service worker: offline app shell and cached libraries.
const VERSION = 'folio-v2.1.0';
const SHELL = `${VERSION}-shell`;
const LIBS = `${VERSION}-libs`;

const SHELL_FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'css/shelf.css', 'js/shelf.js', 'img/grove/canopy.svg', 'img/grove/ivy.svg', 'img/grove/web.svg', 'img/grove/plant.svg', 'img/grove/leaf.svg', 'img/grove/leaf2.svg',
  'js/app.js', 'js/util.js', 'js/db.js', 'js/settings.js', 'js/sheets.js', 'js/reader.js',
  'js/sanitize.js', 'js/text.js', 'js/import.js', 'js/pdf.js', 'js/epub.js', 'js/ocr.js', 'js/viewer.js',
  'vendor/purify.es.mjs', 'vendor/jszip.min.js', 'vendor/Readability.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!k.startsWith(VERSION)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // never touch third-party requests
  if (e.request.method !== 'GET') return;

  // Big, versioned library files (OCR engine, cmaps): cache on first use.
  if (url.pathname.includes('/vendor/')) {
    e.respondWith(cacheFirst(e.request));
    return;
  }
  // App shell: network first so updates arrive, cache when offline.
  e.respondWith(networkFirst(e.request));
});

async function cacheFirst(req) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') (await caches.open(LIBS)).put(req, res.clone());
  return res;
}

// Network first. On a slow connection, fall back to the saved copy after 4 s,
// but only if one exists: otherwise keep waiting for the network.
async function networkFirst(req) {
  const cached = () => caches.match(req, { ignoreSearch: req.mode === 'navigate' })
    .then((hit) => hit || (req.mode === 'navigate' ? caches.match('index.html') : undefined));
  const net = fetch(req).then(async (res) => {
    if (res.ok && res.type === 'basic') (await caches.open(SHELL)).put(req, res.clone());
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(async () => resolve(await cached()), 4000));
  try {
    const first = await Promise.race([net, slow]);
    return first || (await net);
  } catch {
    return (await cached()) || new Response('Offline', { status: 503 });
  }
}
