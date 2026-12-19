// Read-aloud voice: Kokoro-82M (Apache 2.0) running on this computer, inside a Web Worker.
// The model (~90 MB, or ~310 MB for the faster graphics-card version) downloads once from Hugging Face
// and is kept in the browser's cache, so later sessions start in a moment and work offline.
// On localhost a copy in vendor/ is used if one is there (for offline tests); otherwise the CDN.
const local = /^(localhost|127\.0\.0\.1)$/.test(self.location.hostname);
const CDN = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';

let tts = null, loading = null, device = 'wasm';
const queue = []; let busy = false;

async function pickDevice(want) {
  if (want === 'wasm') return 'wasm';
  // The graphics-card voice is only trusted on a real graphics card. On built-in laptop graphics (Intel) and
  // software adapters it can come out garbled on some sentences, so those use the processor unless asked.
  try {
    if (self.navigator.gpu) {
      const a = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (a) {
        const i = a.info || {}, v = String(i.vendor || '').toLowerCase();
        if (want === 'webgpu') return 'webgpu';
        if (!a.isFallbackAdapter && !i.isFallbackAdapter && /nvidia|amd|apple/.test(v)) return 'webgpu';
      }
    }
  } catch (e) {}
  return 'wasm';
}
function load(want) {
  if (loading) return loading;
  loading = (async () => {
    let mod = null;
    if (local) { try { mod = await import(new URL('./vendor/kokoro.web.js', self.location.href).href); mod.env.wasmPaths = new URL('./vendor/ort/', self.location.href).href; } catch (e) { mod = null; } }
    if (!mod) mod = await import(CDN);
    const { KokoroTTS } = mod;
    device = await pickDevice(want);
    const files = new Map();
    const progress_callback = p => {
      if (p.status === 'progress' && p.file) { files.set(p.file, [p.loaded || 0, p.total || 0]); let l = 0, t = 0; for (const [a, b] of files.values()) { l += a; t += b; } postMessage({ type: 'progress', loaded: l, total: t }); }
    };
    try {
      tts = await KokoroTTS.from_pretrained(MODEL, { dtype: device === 'webgpu' ? 'fp32' : 'q8', device, progress_callback });
    } catch (e) {
      if (device !== 'webgpu') throw e;
      device = 'wasm'; files.clear();
      tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm', progress_callback });
    }
    // a short warm-up so the first sentence comes quickly
    try { await tts.generate('Ready.', { voice: 'af_heart' }); } catch (e) {}
    postMessage({ type: 'ready', device });
  })().catch(e => { loading = null; postMessage({ type: 'error', message: String(e && e.message || e) }); throw e; });
  return loading;
}
async function pump() {
  if (busy) return; busy = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      if (job.cancelled) continue;
      try {
        await load(job.device);
        const t0 = performance.now();
        const out = await tts.generate(job.text, { voice: job.voice, speed: job.speed });
        const pcm = out.audio instanceof Float32Array ? out.audio : new Float32Array(out.audio);
        postMessage({ type: 'audio', id: job.id, pcm, sr: out.sampling_rate, voice: job.voice, speed: job.speed, ms: performance.now() - t0 }, [pcm.buffer]);
      } catch (e) { postMessage({ type: 'fail', id: job.id, message: String(e && e.message || e) }); }
    }
  } finally { busy = false; }
}
onmessage = e => {
  const m = e.data;
  if (m.type === 'load') load(m.device).catch(() => {});
  else if (m.type === 'gen') { queue.push(m); pump(); }
  else if (m.type === 'cancel') { for (const j of queue) if (!m.keep || !m.keep.includes(j.id)) j.cancelled = true; }
};
