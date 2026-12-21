// Read-aloud engine for MagXperience: kokoro-js (voices + phonemizer) on transformers.js 4 / onnxruntime-web 1.31.
export { KokoroTTS } from './node_modules/kokoro-js/dist/kokoro.js';   // not 'kokoro-js': its browser build carries transformers.js 3
export { env } from '@huggingface/transformers';
