# voice/: the read-aloud engine and model, served by the app itself

Everything the read-aloud voice needs, so it downloads from this site (no third-party CDN), works
cross-origin isolated on every browser including Safari, and is kept by the service worker
(cache `VOICE` in `sw.js`) after the first use.

| Path | What | Source | License |
|---|---|---|---|
| `engine.js` | kokoro-js 1.2.1 (voices, phonemizer) bundled with transformers.js 4.3.2 | npm `kokoro-js`, `@huggingface/transformers` | Apache-2.0 |
| `ort/` | onnxruntime-web 1.31.0-dev.20260914 (WebAssembly, multi-threaded, WebGPU) | npm `onnxruntime-web` | MIT |
| `kokoro/` | Kokoro-82M v1.0: config, tokenizer, the 8 voices in the app's picker | huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX | Apache-2.0 |
| `kokoro/onnx/model.onnx` | the model graph; its weights live in `model.onnx_data` | made from `onnx/model.onnx` (fp32) | Apache-2.0 |
| `kokoro/onnx/model.q.*.bin`, `model.qidx.json` | the weights, 8 bits each in blocks of 128 with one 32-bit scale per block (84 MB instead of 326 MB), in 30 MB parts | made by `build/pack_weights.py` | Apache-2.0 |

`tts-worker.js` answers the engine's Hugging Face requests from here, and turns the packed weights back
into 32-bit numbers as they load, so the engine runs its fastest full-precision path. Low-memory devices
use the smaller official 8-bit model (`model_quantized.onnx`) from Hugging Face instead.

Rebuild with `build/build.sh`, then rename `VOICE` in `sw.js`.
