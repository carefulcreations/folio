// Natural AI voices: open-source Piper neural voices, downloaded once and run entirely on the device.
// Nothing you read is sent anywhere: the only network traffic is the one-time voice download.

const HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/';
const CACHE = 'folio-voices'; // kept across app updates (see sw.js)

export const NATURAL = [
  { id: 'en_US-lessac-medium', name: 'Lessac', desc: 'American · woman · clear, warm', mb: 63 },
  { id: 'en_US-ryan-medium', name: 'Ryan', desc: 'American · man · steady', mb: 63 },
  { id: 'en_US-amy-medium', name: 'Amy', desc: 'American · woman · bright', mb: 63 },
  { id: 'en_US-joe-medium', name: 'Joe', desc: 'American · man · relaxed', mb: 63 },
  { id: 'en_GB-alba-medium', name: 'Alba', desc: 'Scottish · woman', mb: 63 },
  { id: 'en_GB-northern_english_male-medium', name: 'Northern English', desc: 'British · man', mb: 63 },
];

const ENGINE_FILES = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm',
  'piper_phonemize.mjs', 'piper_phonemize.wasm', 'piper_phonemize.data'];
const ENGINE = ENGINE_FILES.map((f) => new URL(`../vendor/piper/${f}`, import.meta.url).href);
export const ENGINE_MB = 30;

function modelUrl(id) {
  const [loc, name, q] = id.split('-');
  return `${HF}${loc.split('_')[0]}/${loc}/${name}/${q}/${id}.onnx`;
}

export const naturalSupported = () => typeof WebAssembly === 'object' && 'caches' in window
  && typeof Worker === 'function' && typeof BigInt64Array === 'function';

export async function installed() {
  if (!('caches' in window)) return [];
  const c = await caches.open(CACHE);
  const have = new Set((await c.keys()).map((r) => r.url));
  const engine = ENGINE.every((u) => have.has(u));
  return engine ? NATURAL.filter((v) => have.has(modelUrl(v.id)) && have.has(modelUrl(v.id) + '.json')).map((v) => v.id) : [];
}

/** Download a voice (and the engine, the first time). onProgress gets 0..1. */
export async function download(id, onProgress, signal) {
  const v = NATURAL.find((x) => x.id === id);
  if (!v) throw new Error('Unknown voice');
  navigator.storage?.persist?.().catch(() => {});
  const c = await caches.open(CACHE);
  const need = [];
  for (const u of ENGINE) if (!(await c.match(u))) need.push(u);
  const url = modelUrl(id);
  const total = (v.mb + (need.length ? ENGINE_MB : 0)) * 1e6;
  let loaded = 0;
  const grab = async (u) => {
    const res = await fetch(u, { signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const reader = res.body.getReader();
    const parts = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.length;
      onProgress?.(Math.min(0.99, loaded / total));
    }
    const type = res.headers.get('Content-Type') || 'application/octet-stream';
    return new Response(new Blob(parts, { type }), { headers: { 'Content-Type': type } });
  };
  const got = [];
  for (const u of [...need, url + '.json', url]) got.push([u, await grab(u)]);
  for (const [u, r] of got) await c.put(u, r);
  onProgress?.(1);
}

export async function remove(id) {
  const c = await caches.open(CACHE);
  await c.delete(modelUrl(id));
  await c.delete(modelUrl(id) + '.json');
  if (loadedId === id) { worker?.terminate(); worker = null; loadedId = null; }
  if (!(await installed()).length) for (const u of ENGINE) await c.delete(u);
}

// ---------------------------------------------------------------- engine (web worker)

let worker = null;
let loadedId = null;
let loading = null;
let sampleRate = 22050;
let seq = 0;
const pending = new Map();

function call(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

function startWorker() {
  worker = new Worker(new URL('./voice-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    data.error ? p.reject(new Error(data.error)) : p.resolve(data);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'Voice engine stopped'));
    pending.clear();
    worker?.terminate();
    worker = null;
    loadedId = null;
  };
}

async function ensure(id) {
  if (loadedId === id && worker) return;
  if (loading?.id === id) return loading.p;
  const p = (async () => {
    const c = await caches.open(CACHE);
    const url = modelUrl(id);
    const [m, j] = await Promise.all([c.match(url), c.match(url + '.json')]);
    if (!m || !j) throw new Error('This voice isn’t downloaded');
    if (!worker) startWorker();
    const model = await m.arrayBuffer();
    const config = await j.json();
    const r = await call({ type: 'load', model, config }, [model]);
    sampleRate = r.sampleRate;
    loadedId = id;
  })();
  loading = { id, p };
  try { await p; } finally { loading = null; }
}

/** Speak `text` with voice `id`; resolves to a playable WAV blob URL. */
export async function synth(id, text, rate = 1) {
  await ensure(id);
  const r = await call({ type: 'speak', text, rate });
  return URL.createObjectURL(new Blob([wav(r.audio, sampleRate)], { type: 'audio/wav' }));
}

function wav(samples, rate) {
  const n = samples.length;
  const v = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0, o = 44; i < n; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return v.buffer;
}
