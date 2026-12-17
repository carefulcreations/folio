# AI voice engine (optional, downloaded only when a voice is chosen)

- `ort.wasm.min.mjs`, `ort-wasm-simd-threaded.*` — ONNX Runtime Web 1.22.0, MIT (see LICENSE-onnxruntime).
- `piper_phonemize.*` — piper-phonemize compiled to WebAssembly (@diffusionstudio/piper-wasm 1.0.0, MIT),
  which includes espeak-ng and its language data (GPL-3.0; source: https://github.com/espeak-ng/espeak-ng).
- Voice models are not stored here: they are downloaded from https://huggingface.co/diffusionstudio/piper-voices
  (Piper voices, https://github.com/rhasspy/piper; each voice has its own dataset license, see its MODEL_CARD).
