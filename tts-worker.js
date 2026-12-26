// Read-aloud voice: Kokoro-82M (Apache 2.0) running on this computer, inside a Web Worker.
// Everything it needs is served by the app itself, from voice/ (see voice/README.md):
//  - voice/engine.js: kokoro-js (voices, text-to-sounds) on transformers.js 4 / onnxruntime-web 1.31.
//  - voice/kokoro/: the model. Its weights are stored as 8-bit numbers in blocks of 128 with one scale each
//    (84 MB instead of 326 MB), and turned back into ordinary 32-bit weights here, so the engine runs its
//    fastest full-precision path. That path is about twice as fast as the old 8-bit model on the processor.
// The service worker keeps these files, so later sessions start without a download and work offline.
// The engine asks for Hugging Face addresses; the fetch below answers them from voice/ instead.
const BASE = new URL('./voice/', self.location.href).href;
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const HF = /^https:\/\/huggingface\.co\/onnx-community\/Kokoro-82M-v1\.0-ONNX\/resolve\/[^/]+\/(.+)$/;

let tts = null, loading = null, device = 'wasm', packed = true;
const queue = []; let busy = false;

// ---- download progress, summed over every file
const files = new Map();
function progress(key, loaded, total) {
  files.set(key, [loaded, total]); let l = 0, t = 0; for (const [a, b] of files.values()) { l += a; t += b; }
  postMessage({ type: 'progress', loaded: l, total: t });
}
async function grab(url, key, into, at) {
  const r = await realFetch(url);
  if (!r.ok) throw new Error('voice file missing: ' + key + ' (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !into) { const b = new Uint8Array(await r.arrayBuffer()); progress(key, b.byteLength, b.byteLength); if (into) into.set(b, at); return b; }
  const rd = r.body.getReader(); let got = 0;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    into.set(value, at + got); got += value.byteLength; progress(key, got, Math.max(total, got));
  }
  return null;
}

// ---- the packed weights, turned back into 32-bit numbers
async function unpacked() {
  const idx = await (await realFetch(BASE + 'kokoro/onnx/model.qidx.json')).json();
  const qsize = idx.parts.reduce((a, p) => a + p[1], 0);
  for (const [name, n] of idx.parts) files.set(name, [0, n]);
  const q = new Uint8Array(qsize); let at = 0;
  for (const [name, n] of idx.parts) { await grab(BASE + 'kokoro/onnx/' + name, name, q, at); at += n; }
  const out = new ArrayBuffer(idx.size), f = new Float32Array(out), u8 = new Uint8Array(out), B = idx.block;
  for (const [off, n, pos, kind] of idx.items) {
    if (!kind) { u8.set(q.subarray(pos, pos + n), off); continue; }
    const nb = Math.ceil(n / B), sc = new Float32Array(q.buffer, pos, nb), v = new Int8Array(q.buffer, pos + nb * 4, n), o = off / 4;
    for (let b = 0; b < nb; b++) { const s = sc[b], e = Math.min(n, (b + 1) * B); for (let i = b * B; i < e; i++) f[o + i] = v[i] * s; }
  }
  return new Response(out, { status: 200, headers: { 'content-length': String(idx.size), 'content-type': 'application/octet-stream' } });
}

const realFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const m = HF.exec(url);
  // the 8-bit model (used only on low-memory devices) still comes from Hugging Face
  if (!m || /model_quantized/.test(m[1])) return realFetch(input, init);
  const path = m[1];
  if (path === 'config.json') {
    const c = await (await realFetch(BASE + 'kokoro/config.json')).json();
    if (packed) c['transformers.js_config'] = { ...(c['transformers.js_config'] || {}), use_external_data_format: true };
    return new Response(JSON.stringify(c), { headers: { 'content-type': 'application/json' } });
  }
  if (path === 'onnx/model.onnx_data') return unpacked();
  const r = await realFetch(BASE + 'kokoro/' + path);
  if (r.ok && r.body) {   // count it in the progress, without holding it twice
    const total = +r.headers.get('content-length') || 0; let got = 0;
    const body = r.body.pipeThrough(new TransformStream({ transform(ch, ctl) { got += ch.byteLength; progress(path, got, Math.max(total, got)); ctl.enqueue(ch); } }));
    return new Response(body, { status: r.status, headers: r.headers });
  }
  return r;
};

let gpuName = '';
async function pickDevice(want) {
  if (want === 'wasm') return 'wasm';
  // Any real graphics card, built-in laptop graphics (Intel) included: on a 12-core laptop with Iris Xe, on battery,
  // it made speech 1.5x faster than it is spoken, while the processor at its best only just kept up (1.0-1.1x).
  // Built-in graphics can garble very long sentences (onnxruntime issue 29807), so the page sends it short phrases.
  try {
    if (self.navigator.gpu) {
      const a = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (a) {
        const i = a.info || {}, v = String(i.vendor || '').toLowerCase();
        gpuName = [v, i.architecture].filter(Boolean).join(' ');
        if (want === 'webgpu') return 'webgpu';
        if (!a.isFallbackAdapter && !i.isFallbackAdapter && /nvidia|amd|apple|intel/.test(v)) return 'webgpu';
      }
    }
  } catch (e) {}
  return 'wasm';
}
function load(want, safe, threads) {
  if (loading) return loading;
  loading = (async () => {
    const mod = await import(BASE + 'engine.js');
    const { KokoroTTS, env } = mod;
    env.allowLocalModels = false;
    env.backends.onnx.wasm.wasmPaths = { mjs: BASE + 'ort/ort-wasm-simd-threaded.asyncify.mjs', wasm: BASE + 'ort/ort-wasm-simd-threaded.asyncify.wasm' };
    // one engine using several cores when the page is cross-origin isolated (see sw.js), else one
    const hc = self.navigator.hardwareConcurrency || 4;
    env.backends.onnx.wasm.numThreads = !self.crossOriginIsolated ? 1 : threads || Math.max(1, Math.min(4, hc - 1));
    device = safe ? 'wasm' : await pickDevice(want);
    // low-memory devices, or after a crash: the smaller 8-bit model (slower, ~150 MB less memory)
    packed = !safe;
    // the service worker keeps voice/, so no second copy; the 8-bit model comes from Hugging Face and is kept
    // in the engine's own cache ("transformers-cache"), so it still loads offline
    env.useBrowserCache = !packed;
    const opts = d => ({ dtype: packed ? 'fp32' : 'q8', device: d });
    try {
      tts = await KokoroTTS.from_pretrained(MODEL, opts(device));
    } catch (e) {
      if (device !== 'webgpu') throw e;
      device = 'wasm';
      tts = await KokoroTTS.from_pretrained(MODEL, opts('wasm'));
    }
    // a short warm-up so the first sentence comes quickly
    try { await tts.generate('Ready.', { voice: 'af_heart' }); } catch (e) {}
    postMessage({ type: 'ready', device, threads: device === 'wasm' ? env.backends.onnx.wasm.numThreads : 0, isolated: self.crossOriginIsolated, gpu: device === 'webgpu' ? gpuName : '', model: packed ? 'Kokoro fp32 (packed)' : 'Kokoro 8-bit' });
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
        await load(job.device, job.safe, job.threads);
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
  if (m.type === 'load') load(m.device, m.safe, m.threads).catch(() => {});
  else if (m.type === 'gen') { queue.push(m); pump(); }
  else if (m.type === 'cancel') { for (const j of queue) if (!m.keep || !m.keep.includes(j.id)) j.cancelled = true; }
};
