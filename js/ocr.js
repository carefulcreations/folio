// On-device OCR with Tesseract. All engine and language files are served by this app;
// no image ever leaves the phone.
import { checkAbort } from './util.js';
import { joinLines } from './text.js';

let workerP = null;
let onLog = null;

const abs = (p) => new URL(p, document.baseURI).href;

async function getWorker() {
  if (!workerP) {
    workerP = (async () => {
      const mod = await import('../vendor/tesseract/tesseract.esm.min.js');
      const createWorker = mod.createWorker || mod.default?.createWorker;
      return createWorker('eng', 1 /* LSTM engine */, {
        workerPath: abs('vendor/tesseract/worker.min.js'),
        corePath: abs('vendor/tesseract/core'),
        langPath: abs('vendor/tesseract/lang'),
        workerBlobURL: false,
        gzip: true,
        logger: (m) => onLog && onLog(m),
        errorHandler: (e) => console.warn('OCR', e),
      });
    })();
    workerP.catch(() => { workerP = null; });
  }
  return workerP;
}

export async function terminateOcr() {
  if (!workerP) return;
  const w = await workerP.catch(() => null);
  workerP = null;
  if (w) await w.terminate().catch(() => {});
}

/** Load an image Blob into a canvas, downscaled so OCR stays fast on phones. */
export async function imageToCanvas(blob, maxSide = 2600) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      bmp = await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = () => rej(new Error('That image format could not be opened. Try a JPG or PNG.'));
        img.src = url;
      });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  const w0 = bmp.width, h0 = bmp.height;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * scale);
  c.height = Math.round(h0 * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

/**
 * Recognise one image (canvas/blob). Returns plain text with blank lines between paragraphs.
 * progress(frac) gets 0..1 for this image.
 */
export async function ocrImage(source, { signal, progress } = {}) {
  checkAbort(signal);
  onLog = (m) => {
    if (m.status === 'recognizing text' && progress) progress(m.progress || 0);
  };
  const worker = await getWorker();
  const onAbort = () => terminateOcr();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const { data } = await worker.recognize(source, {}, { text: true, blocks: true });
    checkAbort(signal);
    return blocksToText(data);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    onLog = null;
  }
}

/** Use Tesseract's paragraph structure when available; fall back to its text. */
function blocksToText(data) {
  const paras = [];
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      const lines = (para.lines || []).map((l) => l.text);
      const conf = para.confidence ?? 100;
      const t = joinLines(lines);
      if (t && conf > 25) paras.push(t);
    }
  }
  if (paras.length) return paras.join('\n\n');
  return (data.text || '').replace(/\n(?!\n)/g, ' ');
}
