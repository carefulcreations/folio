// Natural voice engine (runs off the main thread so reading stays smooth).
// Piper: text -> phonemes (espeak-ng, compiled to WebAssembly) -> neural voice model (ONNX) -> audio.
// Everything runs on the device; the model bytes are handed in by the page.
import * as ort from '../vendor/piper/ort.wasm.min.mjs';
import { createPiperPhonemize } from '../vendor/piper/piper_phonemize.mjs';

const BASE = new URL('../vendor/piper/', import.meta.url).href;
ort.env.wasm.wasmPaths = BASE;
ort.env.wasm.numThreads = 1;

let session = null;
let config = null;
let phonWasm = null;
let phonData = null;

async function bytes(name) {
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`Could not load ${name}`);
  return res.arrayBuffer();
}

async function phonemize(text) {
  if (!phonWasm) [phonWasm, phonData] = await Promise.all([bytes('piper_phonemize.wasm'), bytes('piper_phonemize.data')]);
  return new Promise((resolve, reject) => {
    let done = false;
    createPiperPhonemize({
      wasmBinary: phonWasm,
      getPreloadedPackage: () => phonData,
      locateFile: (f) => BASE + f,
      print: (line) => {
        if (done) return;
        try { done = true; resolve(JSON.parse(line).phoneme_ids); } catch (e) { reject(e); }
      },
      printErr: () => {},
    }).then((mod) => {
      mod.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
      if (!done) setTimeout(() => !done && reject(new Error('No phonemes')), 0);
    }, reject);
  });
}

async function speak(text, rate) {
  const ids = await phonemize(text);
  const inf = config.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    // length_scale > 1 is slower speech; the reading speed setting maps onto it.
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) / (rate || 1), inf.noise_w ?? 0.8]), [3]),
  };
  if (config.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const out = await session.run(feeds);
  return out.output.data;
}

// One job at a time: the model can't run two sentences at once.
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };

async function handle(m) {
  try {
    if (m.type === 'load') {
      config = m.config;
      if (session) await session.release?.();
      session = await ort.InferenceSession.create(new Uint8Array(m.model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      // Warm up the phonemizer so the first sentence is quick.
      await phonemize('Ready.');
      self.postMessage({ id: m.id, ok: true, sampleRate: config.audio.sample_rate });
    } else if (m.type === 'speak') {
      const t0 = performance.now();
      const audio = await speak(m.text, m.rate);
      self.postMessage({ id: m.id, ok: true, audio, ms: performance.now() - t0 }, [audio.buffer]);
    }
  } catch (e) {
    self.postMessage({ id: m.id, error: String(e?.message || e) });
  }
}
