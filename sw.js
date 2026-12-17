// Folio service worker: offline app shell, cached libraries, and the Android share target.
const VERSION = 'folio-v1.5.0';
const VOICES = 'folio-voices'; // AI voices + their engine: big, so kept across updates
const SHELL = `${VERSION}-shell`;
const LIBS = `${VERSION}-libs`;

const SHELL_FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/util.js', 'js/db.js', 'js/settings.js', 'js/sheets.js', 'js/reader.js',
  'js/sanitize.js', 'js/text.js', 'js/import.js', 'js/pdf.js', 'js/epub.js', 'js/ocr.js', 'js/podcast.js', 'js/viewer.js',
  'js/natural-voice.js', 'js/voice-worker.js',
  'vendor/purify.es.mjs', 'vendor/jszip.min.js', 'vendor/Readability.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!k.startsWith(VERSION) && k !== VOICES) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // never touch third-party requests (link imports)

  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;

  // Big, versioned library files (OCR engine, fonts, cmaps): cache on first use.
  // Voice engine: stored by the page when a voice is downloaded; never copied into the libs cache.
  if (url.pathname.includes('/vendor/piper/')) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
    return;
  }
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

// ---- Share target: stash shared files/text in IndexedDB, then open the app to import them.
function inbox() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('folio-inbox', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('items', { autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function receiveShare(req) {
  try {
    const form = await req.formData();
    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0 && f.size < 300 * 1024 * 1024).slice(0, 20);
    const item = {
      title: String(form.get('title') || '').slice(0, 300),
      text: String(form.get('text') || '').slice(0, 2_000_000),
      url: String(form.get('url') || '').slice(0, 2000),
      files,
      at: Date.now(),
    };
    const db = await inbox();
    await new Promise((res, rej) => {
      const t = db.transaction('items', 'readwrite');
      t.objectStore('items').add(item);
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
    });
    db.close();
  } catch (e) {
    // fall through: the app opens anyway
  }
  return Response.redirect('./?share=1', 303);
}
