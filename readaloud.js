/* Read aloud: a natural neural voice (Kokoro, running on this computer) reads the magazine to you.
   It follows guided reading: the camera glides to the column being read, each word lights up as it
   is spoken inside a soft wash over its sentence, and the page turns by itself when the text runs on.
   While listening: Space pauses, ← → skip a sentence, ↑ ↓ jump a column, double-click reads from there. */
{
'use strict';
const R = window.__read; if (!R) throw new Error('read-aloud needs the reader');
const { MAG, guide } = R;
const $ = id => document.getElementById(id);

const VOICES = [
  ['af_heart', 'Heart', 'US · female'], ['af_bella', 'Bella', 'US · female'], ['bf_emma', 'Emma', 'UK · female'],
  ['am_michael', 'Michael', 'US · male'], ['am_fenrir', 'Fenrir', 'US · male'], ['am_puck', 'Puck', 'US · male'],
  ['bm_george', 'George', 'UK · male'], ['bm_fable', 'Fable', 'UK · male'],
];
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
const opts = {
  voice: VOICES.some(v => v[0] === store.get('mag.voice')) ? store.get('mag.voice') : 'af_heart',
  speed: Math.min(1.5, Math.max(0.8, +store.get('mag.ttsSpeed') || 1)),
};
const AHEAD = Math.max(2, Math.min(20, +(/[?&]ttsahead=(\d+)/.exec(location.search) || [])[1] || 3));
const DEBUG = /[?&]ttsdebug\b/.test(location.search);
// Every device gets the full voice, served by the app in a packed form (84 MB; ~330 MB of memory once unpacked).
// Phones run it on the processor: the graphics-card version can be more than a phone browser allows a page.
// Computers short of memory get the small 8-bit version (~90 MB, slower). If loading the voice ever stopped
// half-way without the page closing normally (a crash), the small one is used from then on, and the voice is
// not loaded again by itself.
const MOBILE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
const CRASHED = !!store.get('mag.ttsLoad');
const CRASHES = (+store.get('mag.ttsCrashes') || 0) + (CRASHED ? 1 : 0);
if (CRASHED) { store.set('mag.ttsCrashes', String(CRASHES)); store.set('mag.ttsSafe', '1'); store.set('mag.ttsLoad', ''); try { localStorage.removeItem('mag.ttsLoad'); } catch (e) {} }
const SAFE = (navigator.deviceMemory && navigator.deviceMemory <= 4) || store.get('mag.ttsSafe') === '1';
const raTestQ = (() => { try { return location.search + '&' + (sessionStorage.getItem('mag.testq') || ''); } catch (e) { return location.search; } })();   // test switches (see index.html)
let WANT_DEVICE = (/[?&]ttsdevice=(webgpu|wasm)\b/.exec(raTestQ) || [])[1] ||   // ?ttsdevice=… for a test, not saved
  (/[?&]tts=wasm\b/.test(location.search) || SAFE || MOBILE ? 'wasm' : (store.get('mag.ttsDevice2') || 'auto'));   // a new key: choices saved before Intel graphics were used (mag.ttsDevice) no longer apply
addEventListener('pagehide', () => { try { localStorage.removeItem('mag.ttsLoad'); } catch (e) {} });
// Three levels, as the Kokoro demo does it: the full voice on the graphics card where the browser offers one; else
// on the processor (also the full voice: on a 12-core laptop it was faster there than the 8-bit one, 0.87x vs 0.53x
// speech; the 8-bit one is kept for computers short of memory); and where even that is too slow, so the natural
// voice would pause between sentences, this browser's own voice (instant, less natural). Which level a device needs
// is measured on its first sentences (judge) and remembered; the voice menu can try the natural voice again.
const BASIC_CUT = +(/[?&]ttscut=([\d.]+)/.exec(raTestQ) || [])[1] || 0.9;   // speed (x speech) below which the natural voice can't keep up
let BASIC = 'speechSynthesis' in self && (store.get('mag.ttsBasic') === '1' || !self.WebAssembly ||
  (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2) || (navigator.deviceMemory && navigator.deviceMemory <= 2));
if ('speechSynthesis' in self) { speechSynthesis.getVoices(); speechSynthesis.addEventListener?.('voiceschanged', () => speechSynthesis.getVoices()); }

// ---------- the voice engine (workers) ----------
// One worker, on the graphics card or on several processor cores. If this computer then makes speech slower than
// it is spoken, more workers are added (each its own copy of the voice, ~330 MB), as far as its cores allow.
// Without cross-origin isolation each worker has one core, so two start at once.
let engine = 'off';                          // off | loading | ready | error
const pool = [], jobs = [], waiting = new Map();
let jobSeq = 0;
const HC = navigator.hardwareConcurrency || 4;
// per worker: on 8+ cores more threads help (a 12-core Iris Xe laptop: 4 threads 0.87x, 8 threads 1.03x), leaving a few for the page
const THREADS = !self.crossOriginIsolated ? 1 : HC >= 8 ? Math.min(8, HC - 4) : Math.max(1, Math.min(4, HC - 1));
const MAXW = SAFE || MOBILE ? 1 : Math.max(1, Math.min(navigator.deviceMemory && navigator.deviceMemory < 8 ? 2 : 3, Math.floor((self.crossOriginIsolated ? HC - 1 : HC) / Math.max(THREADS, self.crossOriginIsolated ? 1 : 2))));
// what the voice report (?ttsstats) shows
const stats = { made: [], gaps: [], readyMs: 0, threads: 0, model: '' };
// speed of all workers together, as a multiple of speaking speed (1 = just keeps up)
function speedX() {
  const n = pool.filter(x => x.ready).length, m = stats.made.slice(-6);
  if (m.length) { const sp = m.reduce((a, x) => a + x[0], 0), mk = m.reduce((a, x) => a + x[1], 0); return mk ? n * sp / mk : 0; }   // measured: seconds said per second of work
  return pace.mpc ? n * 65 / (pace.mpc * (opts.speed || 1)) : 0;
}
// slower than speech (or barely keeping up): add a worker, one at a time, while cores allow
function grow() {
  if (engine !== 'ready' || S.device !== 'wasm' || pool.length >= MAXW || pool.some(x => !x.ready)) return;
  if (stats.made.length < 2 || speedX() >= 1.25) return;
  if (DEBUG) console.log('[tts] slower than speech (' + speedX().toFixed(2) + 'x): adding a worker');
  spawn(false);
}
// after a few sentences on this device: too slow for the natural voice? Graphics card -> processor -> browser voice
function judge() {
  const why = t => { stats.judge = t; };
  if (BASIC) return why('browser voice');
  if (engine !== 'ready') return why('waiting for the voice');
  if (!('speechSynthesis' in self) || !speechSynthesis.getVoices().length) return why('off: this browser has no voices of its own');
  if (store.get('mag.ttsNatural') === '1') return why('off: natural voice chosen in the menu');   // after 'Try the natural voice'
  if (pool.some(x => !x.ready) || (S.device === 'wasm' && pool.length < MAXW && speedX() < 1.25)) return why('waiting: adding a worker');
  // only sentences made while the page was in front: a hidden tab is slowed down by the browser
  const m = stats.made.slice((stats.since || 0) + 1).filter(v => v[3] !== 0).slice(-6);   // the very first can include warm-up
  if (m.length < 5) return why(`measuring (${m.length} of 5 sentences made with the page in front)`);
  const n = pool.filter(x => x.ready).length, x = n * m.reduce((a, v) => a + v[0], 0) / (m.reduce((a, v) => a + v[1], 0) || 1);
  if (x >= BASIC_CUT) return why(`ok (${x.toFixed(2)}x)`);
  if (DEBUG) console.log('[tts] too slow for the natural voice on', S.device, x.toFixed(2) + 'x');
  why(`too slow (${x.toFixed(2)}x)`);
  if (S.device === 'webgpu') { flashNote('The graphics chip is slow here, so the voice moves to the processor.'); switchDevice('wasm'); return; }
  useBasic(true);
}
function useBasic(on) {
  const it = S.cur, wi = S.on ? currentWord() : 0;
  S.epoch++; stopSource();
  BASIC = on; store.set('mag.ttsBasic', on ? '1' : '');
  for (const x of pool) x.w.terminate(); pool.length = 0; jobs.length = 0; engine = 'off';
  for (const k of [...inflight.keys()]) settle(k, null);
  for (const r of waiting.values()) r(null); waiting.clear();
  stats.made.length = 0; stats.since = 0;
  if (on) flashNote("This device is too slow for the natural voice without pauses, so it's using the browser's own voice. You can try the natural voice again in the voice menu.");
  else startEngine();
  info(); setVoiceName(); restartHere(it, wi);
}
// this browser's own voice: the best English one it has (the "Natural"/online ones are much better than the rest)
function basicVoice() {
  const vs = speechSynthesis.getVoices().filter(v => /^en([-_]|$)/i.test(v.lang));
  const us = v => /en[-_]US/i.test(v.lang);
  return vs.find(v => /natural/i.test(v.name) && us(v)) || vs.find(v => /natural|online/i.test(v.name)) || vs.find(v => /google/i.test(v.name) && us(v)) ||
    vs.find(v => /samantha|ava|allison|aria|jenny/i.test(v.name)) || vs.find(v => v.default && us(v)) || vs.find(us) || vs[0] || null;
}
function speakBasic(it, ep) {
  const W = it.words, tot = W.reduce((a, w) => a + w.wt + w.pause, 0) || 1;
  // word times guessed from syllables, then pinned to the voice's own word events where the browser sends them
  const est = it.text.length * 0.068 / opts.speed; let acc = 0;
  it.times = W.map(w => { const a = acc / tot * est; acc += w.wt; const b = acc / tot * est; acc += w.pause; return [a, b]; });
  const u = new SpeechSynthesisUtterance(it.text), v = basicVoice();
  u.lang = v ? v.lang : 'en-US'; try { if (v) u.voice = v; } catch (e) {}
  u.rate = opts.speed;
  const nWords = it.text.split(/\s+/).length;
  const fake = { onended: null, stop() { speechSynthesis.cancel(); } };
  u.onstart = () => { if (S.src === fake) S.t0 = audio().currentTime; };
  u.onboundary = e => {
    if (S.src !== fake || e.name && e.name !== 'word') return;
    const before = it.text.slice(0, e.charIndex).split(/\s+/).length - 1;
    const wi = Math.min(W.length - 1, Math.round(before * W.length / nWords));
    S.t0 = audio().currentTime - it.times[wi][0];
  };
  u.onend = u.onerror = () => { if (S.src !== fake) return; const f = fake.onended; if (f) f(); };
  fake.onended = () => { S.src = null; S.idx++; S.endAt = 0; playNext(); };
  S.src = fake; S.cur = it; S.t0 = audio().currentTime + 0.1; S.dur = est;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
  remember(it); status(''); ring(''); mediaMeta(it);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) for (const x of pool) x.hidAt = performance.now(); });
function spawn(first) {
  const w = new Worker('tts-worker.js', { type: 'module' });
  const slot = { w, busy: null, ready: false, t0: performance.now() };
  w.onmessage = e => {
    const m = e.data;
    if (m.type === 'progress') { if (first && engine === 'loading' && m.total > 4e6 && m.loaded < m.total * 0.995) { loadMsg = `Downloading the voice · first time only · ${Math.round(m.loaded / 1048576)} of ${Math.round(m.total / 1048576)} MB`; loadRing = m.loaded / m.total; status(loadMsg); ring('prog', loadRing); } else if (first && engine === 'loading' && loadRing != null) { loadMsg = 'Getting the voice ready…'; loadRing = null; status(loadMsg); ring('spin'); } }
    else if (m.type === 'ready') {
      slot.ready = true; if (first) { stats.readyMs = Math.round(performance.now() - slot.t0); stats.threads = m.threads || 1; stats.model = m.model || ''; } if (!first) pace.start = pace.start * 0.5 + (performance.now() - slot.t0) * 0.5; if (DEBUG) console.log('[tts] worker ready in', Math.round(performance.now() - slot.t0), 'ms', m.device, self.crossOriginIsolated ? 'isolated' : 'one thread');
      if (first) {
        engine = 'ready'; stats.since = stats.made.length; S.device = m.device; S.gpuSmall = m.device === 'webgpu' && !/nvidia|amd|apple/.test(m.gpu || ''); stats.gpu = m.gpu || ''; info(); try { localStorage.removeItem('mag.ttsLoad'); localStorage.removeItem('mag.ttsCrashes'); } catch (e) {} if (S.on && !S.src) { status(''); ring(S.playing ? 'spin' : ''); }
        if (m.device === 'wasm') {
          // without isolation one core per worker is surely too slow: start a second at once (more come if needed)
          if (!self.crossOriginIsolated && MAXW > 1) spawn(false);
        }
      }
      dispatch();
    }
    else if (m.type === 'error') {
      if (!first) { w.terminate(); pool.splice(pool.indexOf(slot), 1); return; }
      engineFailed('The voice could not load. Check the connection, then press play to try again.');
    }
    else if (m.type === 'audio' || m.type === 'fail') {
      if (m.ms && slot.busyLen) { const v = m.ms / slot.busyLen; pace.mpc = pace.mpc ? pace.mpc * 0.7 + v * 0.3 : v; store.set('mag.ttsPace2', pace.mpc.toFixed(1));  if (!menu.hidden) info(); }
      if (DEBUG && m.pcm) console.log('[tts] made', (m.pcm.length / m.sr).toFixed(1), 's of speech in', Math.round(m.ms), 'ms');
      slot.busy = null;
      if (m.type === 'audio' && slot.key) { remember1(slot.key, m); sayCache.put(slot.key, m); }
      if (m.type === 'audio' && m.ms) { stats.made.push([+(m.pcm.length / m.sr).toFixed(1), +(m.ms / 1000).toFixed(1), pool.indexOf(slot), document.hidden || slot.hidAt > slot.busyAt ? 0 : 1]); if (stats.made.length > 400) { stats.made.shift(); stats.since = Math.max(0, (stats.since || 0) - 1); } report(); grow(); judge(); }
      settle(slot.key, m.type === 'audio' ? m : null);
      const r = waiting.get(m.id); if (r) { waiting.delete(m.id); r(m.type === 'audio' ? m : null); }
      dispatch();
    }
  };
  w.onerror = () => { if (first) engineFailed('The voice could not start in this browser.'); };
  w.postMessage({ type: 'load', device: first ? WANT_DEVICE : 'wasm', safe: SAFE, threads: THREADS });
  pool.push(slot);
  return slot;
}
// The first worker failed: stop everything, and forget every queued sentence so a retry voices them again.
function engineFailed(msg) {
  try { localStorage.removeItem('mag.ttsLoad'); } catch (e) {}
  engine = 'error'; for (const x of pool) x.w.terminate(); pool.length = 0; jobs.length = 0;
  for (const k of [...inflight.keys()]) settle(k, null);
  for (const it of S.list) if (!it.res) it.job = null;
  for (const r of waiting.values()) r(null); waiting.clear();
  S.playing = false; setPlayIcon(false);
  status(msg, { ms: 8000 }); ring('');
}
function startEngine() {
  if (pool.length || BASIC) return;
  store.set('mag.ttsLoad', String(Date.now()));
  engine = 'loading'; loadMsg = 'Getting the voice ready…'; loadRing = null; status(loadMsg); ring('spin');
  spawn(true);
}
function dispatch() {
  for (const slot of pool) {
    if (!jobs.length) return;
    if (slot.busy || (!slot.ready && pool.indexOf(slot) > 0)) continue;
    const j = jobs.shift(); slot.busy = j.id; slot.key = j.key; slot.busyAt = performance.now(); slot.busyLen = j.text.length;
    slot.w.postMessage({ type: 'gen', id: j.id, text: j.text, voice: j.voice, speed: j.speed, device: WANT_DEVICE, safe: SAFE, threads: THREADS });
    if (DEBUG) console.log('[tts] gen', pool.indexOf(slot), j.spec ? 'spec' : '', j.voice, JSON.stringify(j.text.slice(0, 60)));
  }
}
function synth(text, now, spec) {    // now: the sentence the listener is waiting for goes to the front; spec: made ahead on a guess
  startEngine();
  const id = ++jobSeq, voice = opts.voice, speed = opts.speed, key = voice + '|' + speed + '|' + text;
  const p = new Promise(res => waiting.set(id, res));
  const o = { id, p }; p.then(r => { o.done = true; });
  const give = r => { const f = waiting.get(id); if (f) { waiting.delete(id); f(r); } };
  const hit = memo.get(key);
  if (hit) { memo.delete(key); memo.set(key, hit); give(hit); return o; }
  // the same words already on their way (made ahead before Listen was pressed, say): wait for those
  const prev = inflight.get(key);
  if (prev) {
    if (now) { const q = jobs.findIndex(j => j.key === key); if (q > 0) jobs.unshift(jobs.splice(q, 1)[0]); }
    prev.p.then(r => { if (!waiting.has(id)) return; if (r) give(r); else queue(); });
    return o;
  }
  queue();
  return o;
  function queue() {
    const job = { id, text, voice, speed, key, spec: !!spec };
    if (!inflight.has(key)) { let done; const ip = new Promise(r => { done = r; }); inflight.set(key, { p: ip, done }); }
    // said before (here or in an earlier visit)? then it plays at once, even before the voice has loaded
    sayCache.get(key).then(r => {
      if (!waiting.has(id)) { if (!jobs.some(j => j.key === key) && !pool.some(x => x.key === key && x.busy)) settle(key, null); return; }   // no longer wanted
      if (r) { remember1(key, r); give(r); settle(key, r); return; }
      jobs[now ? 'unshift' : 'push'](job); dispatch();
    });
  }
}
// words being made right now, by what they are (voice, speed, text): a second ask for the same words waits for
// that sound instead of making it again. Settled when the sound arrives, or with nothing if it is called off.
const inflight = new Map();
function settle(key, r) { const e = key && inflight.get(key); if (e) { inflight.delete(key); e.done(r); } }
// ---------- what was said, kept: the last few dozen sentences, in memory and in the browser ----------
const memo = new Map();
function remember1(key, r) { memo.set(key, r); while (memo.size > 40) memo.delete(memo.keys().next().value); }
const sayCache = (() => {
  let db = null;
  const open = () => db || (db = new Promise(res => {
    try {
      const q = indexedDB.open('magreader-voice', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('said').createIndex('t', 't');
      q.onsuccess = () => res(q.result); q.onerror = () => res(null);
    } catch (e) { res(null); }
  }));
  const tx = async (mode, f) => { const d = await open(); if (!d) return null; return new Promise(res => { try { const t = d.transaction('said', mode); const r = f(t.objectStore('said')); t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => res(null); } catch (e) { res(null); } }); };
  let puts = 0;
  return {
    clear: () => tx('readwrite', st => st.clear()).catch(() => null),
    get: key => tx('readonly', st => st.get(key)).then(v => v ? { pcm: v.pcm, sr: v.sr, voice: v.voice, speed: v.speed, ms: 0, cached: true } : null).catch(() => null),
    put(key, m) {
      tx('readwrite', st => st.put({ t: Date.now(), pcm: m.pcm, sr: m.sr, voice: m.voice, speed: m.speed }, key));
      if (++puts % 10) return;
      // keep the newest 40 sentences (a few MB)
      tx('readwrite', st => { const c = st.count(); c.onsuccess = () => { let n = c.result - 40; if (n <= 0) return; st.index('t').openKeyCursor().onsuccess = e => { const cur = e.target.result; if (!cur || n-- <= 0) return; st.delete(cur.primaryKey); cur.continue(); }; }; return c; });
    },
  };
})();
// a queued sentence nobody needs any more (skipped past): take it out of the queue before a worker starts it
function drop(it) {
  if (!it.job || it.res) return;
  const q = jobs.findIndex(j => j.id === it.job.id);
  if (q >= 0) settle(jobs.splice(q, 1)[0].key, null);
  const r = waiting.get(it.job.id); waiting.delete(it.job.id); if (r) r(null);
  it.job = null;
}
// After a voice change or a jump, CPU workers still busy with sentences nobody wants are replaced at once
// (they load again from the browser's cache in a moment) instead of finishing old words first.
function freeStale() {
  if (S.device !== 'wasm' || engine !== 'ready') return;
  for (const slot of pool.slice()) {
    if (!slot.busy || waiting.has(slot.busy)) continue;
    const left = slot.busyLen * (pace.mpc || 60) - (performance.now() - slot.busyAt);
    if (left < pace.start * 1.2) continue;          // nearly done: quicker to let it finish
    if (DEBUG) console.log('[tts] stopping a busy worker', Math.round(left), 'ms of work left');
    settle(slot.key, null); slot.w.terminate(); pool.splice(pool.indexOf(slot), 1); spawn(false);
  }
}
// guesses made for a spread you have since left: out of the queue, so they never hold up what you asked for
function dropWarm() {
  for (let q = jobs.length - 1; q >= 0; q--) {
    if (!jobs[q].spec) continue;
    const j = jobs.splice(q, 1)[0]; settle(j.key, null);
    const f = waiting.get(j.id); waiting.delete(j.id); if (f) f(null);
  }
}
function cancelAll() {
  for (const j of jobs) settle(j.key, null);
  jobs.length = 0;
  for (const r of waiting.values()) r(null); waiting.clear();
}

// ---------- the text of a spread, in reading order ----------
const pageCache = new Map();
function pageLines(p) {
  if (!pageCache.has(p)) pageCache.set(p, Promise.resolve(MAG.text ? MAG.text(p) : null).catch(() => null));
  return pageCache.get(p);
}
// everyday English words (from word-frequency lists), to tell a word broken over two lines from two words
let COMMON = new Set();
const commonReady = fetch('words.txt').then(r => r.ok ? r.text() : '').then(t => { COMMON = new Set(t.split(/\s+/)); }).catch(() => {});
// lines of one spread that fall inside its reading columns, column by column
async function spreadLines(k) {
  await commonReady;
  const [L, Rp] = R.pagesOfSpread(k), out = [];
  const REG = R.regions();
  for (const [page, side] of [[L, -1], [Rp, 1]]) {
    if (!page) continue;
    const regs = REG[page] || []; if (!regs.length) continue;
    const t = await pageLines(page); if (!t || !t.lines.length) continue;
    const ls = t.lines.map(l => {
      const text = l.text.replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
      // where each run of characters sits, as a fraction of the page width (only if the text came through unchanged)
      const pieces = l.pieces && text === l.text ? l.pieces.map(p => ({ i0: p.i0, i1: p.i1, x0: p.x0 / t.W, x1: p.x1 / t.W })) : null;
      return { box: [l.x0 / t.W, l.y0 / t.H, l.x1 / t.W, l.y1 / t.H], text, pieces, hy: l.hy || /\u00ad\s*$/.test(l.text) };
    }).filter(l => l.text);
    const used = new Set();
    regs.forEach((r, ri) => {
      const mine = ls.filter(l => {
        if (used.has(l)) return false;
        const cx = (l.box[0] + l.box[2]) / 2, cy = (l.box[1] + l.box[3]) / 2;
        return cx >= r[0] - 0.01 && cx <= r[2] + 0.01 && cy >= r[1] - 0.006 && cy <= r[3] + 0.006;
      }).sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
      // pdf.js drops soft hyphens, so "Tri-/ceratops" arrives as two words. In a justified column the line
      // stops short of the right edge by about a hyphen's width there: that line's last word carries on.
      const ar = t.H / t.W, hs = mine.map(l => (l.box[3] - l.box[1]) * ar).sort((a, b) => a - b), em = hs[hs.length >> 1] || 0;
      const right = Math.max(...mine.map(l => l.box[2])), flush = mine.filter(l => right - l.box[2] < 0.12 * em).length;
      if (em && mine.length >= 4 && flush >= 0.6 * mine.length) mine.forEach((l, i) => {
        const nx = mine[i + 1], gap = right - l.box[2];
        const w1 = (/[a-z]+$/.exec(l.text) || [''])[0], w2 = nx ? (/^[a-z]+/.exec(nx.text) || [''])[0] : '';
        // two everyday words ("frame / work", "theory / was") stay two words: said apart they sound the same anyway
        if (nx && !l.hy && w1 && w2 && !/['’]\w*$/.test(l.text) && gap > 0.25 * em && gap < 0.65 * em && !(COMMON.has(w1) && COMMON.has(w2))) { l.hy = true; if (DEBUG) console.log("[hy]", (gap / em).toFixed(2), l.text.slice(-12), "|", nx.text.slice(0, 12)); }
      });
      for (const l of mine) { used.add(l); out.push({ k, side, ri, page, box: l.box, text: l.text, pieces: l.pieces, hy: l.hy }); }
    });
  }
  return out;
}

// ---------- sentences and words ----------
const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|e\.g|i\.e|Fig|No|Vol|Inc|Ltd|Co|Corp|U\.S|U\.K|a\.m|p\.m|approx|ca|al)\.$/i;
// how long a word takes to say, roughly: its syllables, more for numbers
function sayWeight(w) {
  const t = w.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!t) return 0.3;
  let n = 0;
  const digits = t.replace(/[^0-9]/g, ''); n += digits.length * 1.6;
  const letters = t.replace(/[0-9]/g, '');
  if (letters) { const v = letters.match(/[aeiouy]+/g); let s = v ? v.length : 1; if (/[^aeiouy]e$/.test(letters) && s > 1) s--; n += Math.max(1, s) + letters.length * 0.06; }
  return n;
}
const PAUSE = w => /[.!?…]["”’)\]]*$/.test(w) ? 2.2 : /[;:]$/.test(w) ? 1.5 : /[,)]$/.test(w) || /[—–]$/.test(w) ? 1.0 : 0;
// cut the running text into sentences; returns complete sentences (as words) and the unfinished tail
function cutSentences(lines, final) {
  let text = ''; const words = [];
  let drop = false, prevHy = false;
  for (const l of lines) {
    const t = l.text;
    if (text) {
      if (drop) {}                                       // a drop cap runs straight into its word
      else if (prevHy && /^[a-z]/.test(t)) words[words.length - 1].join = true;   // soft hyphen: one word over two lines
      else if (/[-‐]$/.test(text) && /^[a-z]/.test(t)) {
        // "her-/bivores" is one word; "carbon-/based" is a compound that keeps its hyphen
        const left = (/([a-z]+)[-‐]$/i.exec(text) || ['', ''])[1].toLowerCase(), right = (/^[a-z]+/.exec(t) || [''])[0];
        if (left.length > 2 && right.length > 2 && ((COMMON.has(left) && COMMON.has(right)))) words[words.length - 1].glue = true;
        else { text = text.replace(/[-‐]$/, ''); words[words.length - 1].join = true; }
      }
      else if (!/[—\/]$/.test(text)) text += ' ';
    }
    drop = /^[A-Z]$/.test(t); prevHy = !!l.hy;
    const base = text.length;
    const re = /\S+/g; let m;
    while ((m = re.exec(t))) words.push({ line: l, a: m.index, b: m.index + m[0].length, g: base + m.index, s: m[0] });
    if (drop) words[words.length - 1].join = true;
    text += t;
  }
  const sents = []; let start = 0;
  const re = /[.!?…]["”’)\]]*(?=\s+["“‘(\[]?[A-Z0-9])/g; let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    const piece = text.slice(start, end).trim();
    if (ABBR.test(piece) || /(^|\s)[A-Z]\.$/.test(piece)) continue;
    if (piece.length < 2) continue;
    sents.push([start, end]); start = end; while (text[start] === ' ') start++;
  }
  let tail = [], cutAt = null;
  if (start < text.length) {
    if (final || /[.!?…]["”’)\]]*$/.test(text)) sents.push([start, text.length]);
    else { cutAt = words.find(w => w.g >= start); tail = cutAt ? lines.slice(lines.indexOf(cutAt.line)) : []; }
  }
  const out = [];
  for (const [a, b] of sents) {
    const ws = words.filter(w => w.g >= a && w.g < b);
    if (!ws.length) continue;
    const ps = splitLong(ws);
    ps.forEach((piece, j) => { piece.flows = j < ps.length - 1; piece.cont = j > 0; out.push(piece); });
  }
  return { sentences: out, tail, cutAt };
}
// very long sentences are read in two or three breaths, so the voice starts sooner
function splitLong(ws, limit = 280, hard) {
  const len = ws.reduce((s, w) => s + w.s.length + 1, 0);
  if (len <= limit || ws.length < 12) return [ws];
  let best = -1, bd = 1e9;
  for (let i = 4; i < ws.length - 4; i++) if (/[;:,—–)|•·]$/.test(ws[i].s)) { const d = Math.abs(i - ws.length / 2); if (d < bd) { bd = d; best = i + 1; } }
  // no breath to cut at: only a sentence too long for the voice (it stops after ~500 sounds) is cut in the middle
  if (best < 0 && len > 400) best = Math.round(ws.length / 2);
  if (best < 0) return [ws];
  return [...splitLong(ws.slice(0, best), limit, hard), ...splitLong(ws.slice(best), limit, hard)];
}
// How fast this computer makes speech, learnt as it goes: ms of work per character, and how long a worker takes to start.
// About 65 ms a character is real time. On a slow machine sentences are voiced in shorter phrases so the voice never waits.
const pace = { mpc: Math.max(0, +store.get('mag.ttsPace2') || 0), start: 4000 };   // remembered between visits
// built-in graphics (Intel) can garble long sentences (onnxruntime issue 29807): always short phrases there
function phraseLimit() { if (S.gpuSmall) return 160; const r = pace.mpc / 65; return !pace.mpc || r < 0.5 ? 280 : 170; }
function fitToSpeed(i) {
  const it = S.list[i]; if (!it || it.art || it.job || it.res) return;
  const lim = phraseLimit(); if (it.text.length <= lim) return;
  const parts = splitLong(it.words, lim);
  if (parts.length > 1) S.list.splice(i, 1, ...pieces(it, parts));
}
// a piece cut from an item keeps what it belongs to (a caption keeps its picture)
function like(src, it) { if (src && src.figStop) it.figStop = src.figStop; return it; }
// the pieces of one sentence: all but the last flow on into the next (the voice only breathes between them)
function pieces(src, parts) {
  return parts.map((ws, j) => { ws.cont = j > 0 || !!src.cont; const it = like(src, sentenceOf(ws)); it.flows = j < parts.length - 1 || !!src.flows; it.cont = j > 0 || !!src.cont; return it; });
}
function sentenceOf(ws) {
  let text = '';
  ws.forEach((w, i) => { text += w.join ? w.s.replace(/[-‐]$/, '') : w.s; if (i < ws.length - 1 && !w.join && !w.glue) text += ' '; });
  const lines = []; for (const w of ws) if (!lines.includes(w.line)) lines.push(w.line);
  return { text: speakable(text, ws.cont), words: ws.map(w => ({ ...w, wt: sayWeight(w.s), pause: w.join || w.glue ? 0 : PAUSE(w.s) })), lines, k: lines[lines.length - 1].k, k0: lines[0].k, flows: !!ws.flows, cont: !!ws.cont };
}
function speakable(t, cont) {
  t = t.replace(/\b([A-Za-z])([a-z]+[A-Z][A-Za-z]*)\b/g, (w, a, b) => a + b.toLowerCase())   // small caps that came out as "ReseaRcheRs"
    .replace(/\b[A-Z][A-Z'’]+(?:[\s,]+[A-Z][A-Z'’]*){2,}\b/g, w => w.toLowerCase());   // CAPITAL LEAD-INS, said normally
  t = t.replace(/(\d)\s*[–-]\s*(\d)/g, '$1 to $2').replace(/\s*[—–]\s*/g, ', ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/\s+([,.;:!?])/g, '$1').replace(/,\s*,/g, ',').replace(/^[,\s]+/, '').replace(/\s+/g, ' ').trim();
  return cont ? t : t.replace(/^[a-z]/, c => c.toUpperCase());   // a lead-in in small capitals still starts a sentence
}

// ---------- when each word is spoken: from the audio itself ----------
// Speech start and end come from the waveform; the breaths the voice takes at commas and full stops are
// found as gaps in the sound and pinned to that punctuation; the words between are spread by syllables.
function align(sent, pcm, sr) {
  const hop = Math.round(sr * 0.01), n = Math.floor(pcm.length / hop), env = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * hop, e = j + hop; j < e; j++) s += pcm[j] * pcm[j]; env[i] = Math.sqrt(s / hop); }
  const sorted = Array.from(env).sort((a, b) => a - b), loud = sorted[Math.floor(n * 0.9)] || 0.05;
  const th = Math.max(0.004, loud * 0.08);
  let s0 = 0; while (s0 < n && env[s0] < th) s0++;
  let s1 = n - 1; while (s1 > s0 && env[s1] < th) s1--;
  const gaps = []; let g = -1;
  for (let i = s0; i <= s1; i++) {
    if (env[i] < th * 1.2) { if (g < 0) g = i; }
    else if (g >= 0) { if (i - g >= 9) gaps.push({ a: g, b: i, m: (g + i) / 2 }); g = -1; }
  }
  const W = sent.words, tot = W.reduce((s, w) => s + w.wt + w.pause, 0) || 1;
  const T0 = s0, T1 = s1 + 1;
  const anchors = [{ wi: 0, t: T0 }];
  let acc = 0, lastGap = -1;
  W.forEach((w, i) => {
    acc += w.wt;
    if (w.pause && i < W.length - 1) {
      const exp = T0 + (acc + w.pause / 2) / tot * (T1 - T0);
      let best = -1, bd = (T1 - T0) * 0.18;
      gaps.forEach((gp, gi) => { if (gi > lastGap && Math.abs(gp.m - exp) < bd) { bd = Math.abs(gp.m - exp); best = gi; } });
      if (best >= 0) { lastGap = best; anchors.push({ wi: i + 1, t: gaps[best].b, end: gaps[best].a }); }
    }
    acc += w.pause;
  });
  anchors.push({ wi: W.length, t: T1 });
  const times = new Array(W.length);
  for (let q = 0; q < anchors.length - 1; q++) {
    const A = anchors[q], B = anchors[q + 1];
    const endT = B.end != null ? B.end : B.t;
    const span = i => W[i].wt + (i < B.wi - 1 ? W[i].pause * 0.6 : 0);
    let sum = 0; for (let i = A.wi; i < B.wi; i++) sum += span(i);
    let t = A.t;
    for (let i = A.wi; i < B.wi; i++) {
      const d = span(i) / (sum || 1) * (endT - A.t);
      times[i] = [t / 100, (t + d * W[i].wt / (span(i) || 1)) / 100];
      t += d;
    }
  }
  return times;
}

// ---------- the session ----------
const S = { gen: 0, seeking: false, on: false, playing: false, list: [], idx: 0, built: -1, tail: [], building: false, src: null, t0: 0, dur: 0, epoch: 0, device: '', expect: null, cur: null };
let ctx = null, sink = null, mediaEl = null;
function audio() {
  if (ctx) return ctx;
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  // also play through an <audio> element, so the laptop's media keys and the system media panel work
  try {
    if ('mediaSession' in navigator && ctx.createMediaStreamDestination) {
      const dest = ctx.createMediaStreamDestination();
      mediaEl = new Audio(); mediaEl.srcObject = dest.stream; sink = dest;
    }
  } catch (e) { sink = null; }
  return ctx;
}
function out() { return sink || audio().destination; }

async function buildFrom(k) {     // add spread k's sentences (and its pictures) to the playlist
  const gen = S.gen;
  const lines = await spreadLines(k);
  if (gen !== S.gen) return;
  await Promise.all(R.pagesOfSpread(k).filter(Boolean).map(p => R.figsFor(p)));
  if (gen !== S.gen) return;
  const from = S.list.length;
  S.built = k;
  const final = k >= R.LAST;
  if (!lines.length) {
    if (!S.tail.length) S.list.push({ art: true, k });
    else if (final) { const r = cutSentences(S.tail, true); S.tail = []; for (const ws of r.sentences) S.list.push(sentenceOf(ws)); }
    return;
  }
  const r = cutSentences([...S.tail, ...lines], final);
  S.tail = r.tail;
  // the unfinished sentence waits for the next spread, from the word where it began
  if (r.cutAt && S.tail.length && r.cutAt.a > 0) {
    const l0 = S.tail[0];
    S.tail[0] = { ...l0, text: l0.text.slice(r.cutAt.a), cut: r.cutAt.a + (l0.cut || 0), full: l0.full || l0 };
  }
  for (const ws of r.sentences) S.list.push(sentenceOf(ws));
  addFigures(k, from);
}
// Pictures join the reading where guided reading shows them: after the column they follow. The voice pauses on
// each one; if it has a caption or notes, those are read with the picture in view.
function addFigures(k, from) {
  const stops = R.stopsForSpread(k);
  let prev = null;
  for (const st of stops) {
    if (st.kind === 'col') { prev = st; continue; }
    if (st.kind !== 'fig') continue;
    const mine = (l, side, ri) => l.k === k && l.side === side && (ri == null || l.ri === ri);
    let at = -1;
    if (prev) { for (let i = S.list.length - 1; i >= from; i--) { const it = S.list[i]; if (!it.art && !it.figStop && it.lines.some(l => mine(l, prev.side, prev.ri))) { at = i + 1; break; } } }
    else { const i = S.list.findIndex((it, j) => j >= from && !it.art && !it.figStop && it.lines.some(l => mine(l, st.side))); at = i; }
    if (at < 0) at = S.list.length;
    // after pictures already placed behind the same column, so they keep their order
    while (at < S.list.length && (S.list[at].fig || S.list[at].figStop)) at++;
    const items = [{ art: true, fig: true, k, r: st.r, hold: 1 }];
    const capOf = s => (s.fig.cap || []).map(c => ({ k, side: s.side, ri: -1, page: s.page, box: c.box, text: c.text.replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim() })).filter(l => l.text);
    const caps = [...capOf(st), ...(st.twin ? capOf(st.twin) : [])];
    if (caps.length) for (const ws of cutSentences(caps, true).sentences) { const it = sentenceOf(ws); it.figStop = st.r; items.push(it); }
    else items[0].hold = 3;
    S.list.splice(at, 0, ...items);
  }
}
async function ensureAhead() {
  // S.gen changes only when the playlist is thrown away (a jump), not on a skip or a voice change
  const gen = S.gen;
  // made ahead: enough sentences to cover the next ~40 seconds of listening (at least AHEAD), so a slower computer
  // builds up a lead while the voice speaks, and a long sentence is started well before it is needed
  const secs = it => it.art ? 2 : it.text.length * 0.065 / opts.speed;
  const ahead = () => { let t = 0, n = 0; for (let i = S.idx; i < S.list.length; i++) { t += secs(S.list[i]); n++; if (t >= 40 && n >= AHEAD) return n; } return S.list.length - S.idx < AHEAD + 1 || t < 40 ? -1 : S.list.length - S.idx; };
  while (S.on && ahead() < 0 && S.built < R.LAST && !S.building) {
    S.building = true;
    try { await buildFrom(S.built + 1); } finally { if (gen === S.gen) S.building = false; }
    if (gen !== S.gen) return;      // a jump started a new playlist meanwhile: leave it alone
  }
  const n = Math.max(AHEAD, Math.min(14, ahead() < 0 ? S.list.length - S.idx : ahead()));
  for (let i = S.idx; i < Math.min(S.list.length, S.idx + n); i++) {
    fitToSpeed(i);
    const it = S.list[i]; if (it.art || it.job) continue;
    it.job = synth(it.text, i === S.idx);     // the sentence about to play goes ahead of anything made on a guess
  }
}
// the unfinished sentence at the end of spread k-1, cut where it begins (as buildFrom keeps it)
async function tailBefore(k) {
  if (k <= 0) return [];
  const lines = await spreadLines(k - 1); if (!lines.length) return [];
  const r = cutSentences(lines, false), t = r.tail.slice();
  if (r.cutAt && t.length && r.cutAt.a > 0) { const l0 = t[0]; t[0] = { ...l0, text: l0.text.slice(r.cutAt.a), cut: r.cutAt.a + (l0.cut || 0), full: l0.full || l0 }; }
  return t;
}
// Keep the voice's own quiet at the start and end short and even: a sentence ends with a short rest,
// a phrase that runs on into the next piece only with a breath, so the two sound like one sentence.
function trim(pcm, sr, lead, tail) {
  const hop = Math.round(sr * 0.005), n = Math.floor(pcm.length / hop);
  const lvl = i => { let m = 0; for (let j = i * hop, e = j + hop; j < e; j++) m = Math.max(m, Math.abs(pcm[j])); return m; };
  let a = 0; while (a < n && lvl(a) < 0.012) a++;
  let b = n - 1; while (b > a && lvl(b) < 0.012) b--;
  if (b <= a) return pcm;
  const s0 = Math.max(0, a * hop - Math.round(lead * sr)), s1 = Math.min(pcm.length, (b + 1) * hop + Math.round(tail * sr));
  const out = pcm.slice(s0, s1), f = Math.min(out.length >> 1, Math.round(sr * 0.006));
  for (let i = 0; i < f; i++) { out[i] *= i / f; out[out.length - 1 - i] *= i / f; }   // no clicks at the cuts
  return out;
}
function resetList() {
  S.epoch++; S.gen++; cancelAll(); stopSource();
  S.list = []; S.idx = 0; S.tail = []; S.built = -1; S.endAt = 0; S.building = false; S.seeking = false; S.cur = null;
}
function partOf(l, st) { const cy = (l.box[1] + l.box[3]) / 2, h = (st.r[3] - st.r[1]) / st.parts; return Math.max(0, Math.min(st.parts - 1, Math.floor((cy - st.r[1]) / h))); }
function stopIndexFor(l, stops = guide.stops) {
  let i = stops.findIndex(st => st.kind === 'col' && st.side === l.side && st.ri === l.ri && (st.parts === 1 || partOf(l, st) === st.part));
  if (i < 0) i = stops.findIndex(st => st.kind === 'page' && st.side === l.side);
  return i;
}
// start reading at a guided-reading stop (or a remembered line, or the start of spread k)
async function seekTo(k, stop, at) {
  resetList(); const ep = S.epoch, gen = S.gen;
  S.built = k - 1;
  // hold the build lock while the jump builds its spreads, so nothing else (a voice change starting
  // playback, say) builds the same spread a second time; a newer jump (S.gen) takes over instead
  S.building = true; S.seeking = true;
  let i = -1;
  try {
  // a page that opens in the middle of a sentence: start at its first whole sentence, not mid-phrase
  const tail = await tailBefore(k); if (gen !== S.gen) return;
  S.tail = tail;
  await buildFrom(k); if (gen !== S.gen) return;
  const atLine = l => at && l.page === at.page && Math.abs(l.box[1] - at.y) < 0.004;
  const inStop = l => stop && stop.kind === 'col' && l.k === k && l.side === stop.side && l.ri === stop.ri && (stop.parts === 1 || partOf(l, stop) >= stop.part);
  // a picture stop: start on the picture itself (or, failing that, its first caption sentence)
  const sameR = (a, b) => a && b && (a === b || a.every((v, j) => Math.abs(v - b[j]) < 1e-6));
  const isFig = r => stop && stop.kind === 'fig' && (sameR(r, stop.r) || (stop.twin && sameR(r, stop.twin.r)));
  const find = () => {
    if (stop && stop.kind === 'fig') {
      let f = S.list.findIndex(s => s.fig && s.k === k && isFig(s.r));
      if (f < 0) f = S.list.findIndex(s => !s.art && isFig(s.figStop));
      if (f >= 0) return f;
    }
    let i = at ? S.list.findIndex(s => !s.art && s.lines.some(atLine)) : -1;
    if (i < 0) i = S.list.findIndex(s => !s.art && inStop(s.lines[0]));
    if (i < 0) i = S.list.findIndex(s => !s.art && s.lines.some(inStop));
    return i;
  };
  i = find();
  // the place asked for may sit in a sentence that runs over the page: finish that sentence first
  const tailHas = () => S.tail.some(l => atLine(l.full || l) || inStop(l.full || l));
  for (let n = 0; i < 0 && n < 3 && S.built < R.LAST && tailHas(); n++) {
    await buildFrom(S.built + 1); if (gen !== S.gen) return;
    i = find();
  }
  } finally { if (gen === S.gen) S.building = S.seeking = false; }
  if (i > 0) S.list.splice(0, i);
  quickStart();
  S.idx = 0;
  await ensureAhead(); if (gen !== S.gen) return;
  // a skip or a voice change during the jump left a player waiting: replace it with one from here
  if (S.playing) { if (ep !== S.epoch) S.epoch++; playNext(); }
}
// the first thing said after a jump is kept short, so the voice starts almost at once
function quickStart(i = 0, rest) {
  const it = S.list[i]; if (!it || it.art) return;
  const ws = rest || it.words, parts = splitStart(ws);
  const src = rest && rest[0] !== it.words[0] ? { ...it, cont: true } : it;   // carrying on mid-sentence
  if (parts.length > 1 || rest) S.list.splice(i, 1, ...pieces(src, parts));
}
// The first words come sooner when they are voiced on their own: a short first phrase, then pieces that grow
// (each up to about three times the one before), so every piece is ready before the one ahead of it ends.
// Cuts go only at a natural breath (a comma, a dash) or, failing that, just before a word that starts a new
// phrase ("and", "which", "because", "with"...): never in the middle of a phrase.
const OPENS = new Set('and but or nor so yet that which who whom whose when where while because although though if unless as since until with without from into about after before during through across among between'.split(' '));
const OPENS2 = new Set('in on at of for to by like than'.split(' '));
function cutIn(ws, lo, hi) {
  const br = w => w.pause != null ? w.pause : (w.join || w.glue ? 0 : PAUSE(w.s));
  hi = Math.min(hi, ws.length - 4);
  for (let j = lo; j < hi; j++) if (br(ws[j])) return j;
  const bare = w => w.s.toLowerCase().replace(/[^a-z]/g, ''), small = w => OPENS.has(bare(w)) || OPENS2.has(bare(w)) || /^(a|an|the)$/.test(bare(w));
  const opens = (j, set) => { const nx = ws[j + 1]; return nx && !ws[j].join && !ws[j].glue && !small(ws[j]) && set.has(bare(nx)); };
  for (const set of [OPENS, OPENS2]) for (let j = Math.max(lo, 2); j < hi; j++) if (opens(j, set)) return j;
  return -1;
}
function splitStart(ws) {
  const parts = []; let rest = ws, lo = 2, hi = 12;
  while (rest.length >= 9 && parts.length < 3) {
    const j = cutIn(rest, lo, hi); if (j < 0) break;
    parts.push(rest.slice(0, j + 1)); rest = rest.slice(j + 1);
    const n = j + 1; if (rest.length <= n * 3) break;
    lo = Math.ceil(n * 1.5); hi = n * 3 + 1;
  }
  parts.push(rest);
  return parts;
}
function stopSource() { if (S.src) { S.src.onended = null; try { S.src.stop(); } catch (e) {} S.src = null; } }
async function playNext() {
  if (!S.on || !S.playing) return;
  const ep = S.epoch;
  await ensureAhead();
  if (ep !== S.epoch || !S.playing) return;
  let it = S.seeking ? null : S.list[S.idx];      // while a jump is finding its place, wait
  if (!it) {
    if (S.built >= R.LAST && !S.building && !S.seeking) { finish(); return; }
    setTimeout(() => { if (ep === S.epoch) playNext(); }, 200); return;
  }
  if (it.art) {            // a picture, or a spread of pictures: show it, let it be seen, move on
    S.cur = it; ring(''); status(it.fig ? 'Looking at the picture' : 'A spread of pictures', { ms: it.fig ? it.hold * 1000 : 2600 });
    setTimeout(() => { if (ep !== S.epoch || !S.playing || S.cur !== it) return; S.idx++; S.cur = null; playNext(); }, it.fig ? it.hold * 1000 : 2600);
    return;
  }
  if (BASIC && !speechSynthesis.getVoices().length) { BASIC = false; startEngine(); info(); setVoiceName(); }   // no voices to fall back on after all
  if (BASIC) { speakBasic(it, ep); return; }
  if (it.res && (it.res.voice !== opts.voice || it.res.speed !== opts.speed)) { it.res = null; it.job = null; }   // never another voice
  if (!it.job) { fitToSpeed(S.idx); it = S.list[S.idx]; it.job = synth(it.text, true); }
  if (!it.res) {
    ring('spin');
    // a wait you can notice gets a word of explanation
    const slow = setTimeout(() => { if (ep === S.epoch && !S.src && S.playing) status(engine === 'loading' ? loadMsg : S.idx === 0 ? 'Starting…' : 'The voice is catching up…'); }, 1500);
    const r = await it.job.p; clearTimeout(slow); if (ep !== S.epoch) return;
    if (r && (r.voice !== opts.voice || r.speed !== opts.speed)) { it.job = null; playNext(); return; }
    if (r) { it.res = { ...r, pcm: trim(r.pcm, r.sr, it.cont ? 0.012 : 0.04, it.flows ? 0.09 : 0.32) }; it.times = align(it, it.res.pcm, it.res.sr); }
    else it.job = null;
  }
  if (!S.playing || ep !== S.epoch || S.src) return;
  if (!it.res) { if (engine === 'error') return; S.idx++; playNext(); return; }   // could not be voiced: skip it
  // a phrase that runs on into the next piece starts only when that piece will be ready as it ends:
  // a pause inside a sentence sounds like the voice broke off (a pause between sentences is natural)
  if (it.flows && !it.flowWaited) {
    const nx = S.list[S.idx + 1];
    if (nx && nx.cont && nx.job && !nx.job.done && engine === 'ready') {
      const sl = pool.find(x => x.busy === nx.job.id), dur = it.res.pcm.length / it.res.sr;
      const eta = sl ? (sl.busyAt + sl.busyLen * (pace.mpc || 100) - performance.now()) / 1000 : 1e9;
      it.flowSince = it.flowSince || performance.now();
      // but never for long: on a computer slower than the voice, a short pause mid-sentence beats a long silence
      if (eta > dur - 0.2 && performance.now() - it.flowSince < 5000) {
        ring('spin'); if (performance.now() - it.flowSince > 1500) status(S.endAt ? 'The voice is catching up…' : 'Starting…');
        setTimeout(() => { if (ep === S.epoch && S.playing && !S.src) playNext(); }, 150); return;
      }
    }
    it.flowWaited = true;
  }
  const c = audio();
  const buf = c.createBuffer(1, it.res.pcm.length, it.res.sr); buf.copyToChannel(it.res.pcm, 0);
  const src = c.createBufferSource(); src.buffer = buf; src.connect(out());
  // if the browser won't let the media element play, fall back to plain speakers (no media keys)
  if (sink && mediaEl.paused) mediaEl.play().catch(() => { if (!sink) return; try { src.disconnect(); src.connect(c.destination); } catch (e) {} sink = null; });
  const lag = sink ? 0.03 : 0;                       // the media element adds a little delay
  S.src = src; S.cur = it; S.t0 = c.currentTime + 0.05 + lag; S.dur = buf.duration;
  src.onended = () => {
    if (S.src !== src) return; S.src = null; S.idx++; S.endAt = performance.now();
    // keep the sound of only the last few sentences; going further back makes it again
    for (let i = S.idx - 4; i >= 0 && (S.list[i].res || S.list[i].job); i--) { const o = S.list[i]; o.res = null; o.job = null; o.times = null; }
    playNext();
  };
  src.start(c.currentTime + 0.05);
  if (S.endAt) { stats.gaps.push(Math.round(performance.now() - S.endAt)); if (stats.gaps.length > 200) stats.gaps.shift(); report(); }
  if (DEBUG) console.log('[tts] play', JSON.stringify({ i: S.idx, gap: Math.round(performance.now() - (S.endAt || performance.now())), dur: +buf.duration.toFixed(2), cont: !!it.cont, flows: !!it.flows, text: it.text.slice(0, 70) }));
  remember(it); status(''); ring(''); mediaMeta(it);
}
function finish() { S.playing = false; setPlayIcon(false); status('That was the last page.', { ms: 4000 }); ring(''); clearMarks(); }
// where you were, so listening picks up there next time
function remember(it) { const l = it.lines[0]; store.set('mag.listen.' + MAG.id, JSON.stringify({ k: l.k, page: l.page, y: +l.box[1].toFixed(4) })); }

// ---------- following the voice: camera, page turns, highlight ----------
function nowT() { return audio().currentTime - S.t0; }
function currentWord() {
  const it = S.cur; if (!it || it.art || !S.src || !it.times) return -1;
  const t = nowT(), T = it.times;
  for (let i = T.length - 1; i >= 0; i--) if (t >= T[i][0]) return i;
  return 0;
}
function follow() {
  if (!S.on || !S.playing || R.busy()) return;
  const it = S.cur; if (!it) return;
  let l;
  if (it.art) l = { k: it.k };
  else { const wi = currentWord(); if (wi < 0) return; l = it.words[wi].line; }
  const k = R.targetSpread();
  if (l.k > k) { R.flip(1); return; }   // the text goes on over the page: turn it
  if (l.k < k) { if (S.back) R.flip(-1); return; }   // only an explicit step back turns the page back
  S.back = false;
  const figR = it.fig ? it.r : it.figStop;
  const figIdx = stops => stops.findIndex(x => x.kind === 'fig' && (x.r === figR || (x.twin && x.twin.r === figR)));
  if (!guide.on || guide.spread !== k) {
    const ss = R.stopsForSpread(k);
    const idx = figR ? Math.max(0, figIdx(ss)) : it.art ? 0 : Math.max(0, stopIndexFor(l, ss));
    R.guideStart(k, idx); S.expect = { k, idx: guide.idx };
  }
  if (it.art && !it.fig) return;
  const i = figR ? figIdx(guide.stops) : stopIndexFor(l);
  if (i >= 0 && i !== guide.idx) { guide.idx = i; R.applyStop(guide.stops[i], 0.9); }
  S.expect = { k: guide.spread, idx: guide.idx };
}
// the reader moved somewhere else (double-click, the strip, the toolbar arrows): read from there
function watchUser() {
  if (!S.on || !S.expect || R.busy()) return;
  // a page turned by hand (toolbar, strip, contents, a drag): read from the top of that spread.
  // Those jumps can switch the guide off on the way (zooming out does), so check them first.
  const tk = R.targetSpread(), it = S.cur || S.list[S.idx];
  if (it && (!guide.on || tk !== guide.spread)) {
    const wi = it === S.cur ? currentWord() : -1, lk = it.art ? it.k : wi >= 0 ? it.words[wi].line.k : it.k0;
    if (lk !== tk) { R.guideStart(tk, 0); S.expect = { k: tk, idx: guide.idx }; seekTo(tk, guide.stops[0]); return; }
  }
  if (!guide.on) { if (S.playing) pause('Paused'); S.expect = null; return; }
  if (guide.spread !== S.expect.k || guide.idx !== S.expect.idx) {
    S.expect = { k: guide.spread, idx: guide.idx };
    seekTo(guide.spread, guide.stops[guide.idx]);
  }
}
// width of text in a proportional face, to place a word inside its line
function cw(c) { return c === ' ' ? 0.55 : /[iljtfrI.,'’:;!|()\[\]]/.test(c) ? 0.55 : /[mwMW—]/.test(c) ? 1.45 : /[A-Z0-9]/.test(c) ? 1.18 : 1; }
function cumOf(l) {
  const full = l.full || l;
  if (!full.cum) { const t = full.text, c = [0]; for (let i = 0; i < t.length; i++) c.push(c[i] + cw(t[i])); full.cum = c; }
  return full.cum;
}
// where character ci of a line sits, as a page-width fraction: exact runs from the PDF where there are any,
// estimated letter widths inside a run
function xAt(l, ci) {
  const full = l.full || l, b = full.box, cum = cumOf(l), tot = cum[cum.length - 1] || 1;
  const P = full.pieces;
  if (P && P.length) {
    let p = P.find(q => ci >= q.i0 && ci <= q.i1);
    if (!p) p = ci < P[0].i0 ? P[0] : P[P.length - 1];
    const span = (cum[p.i1] - cum[p.i0]) || 1, f = Math.max(0, Math.min(1, (cum[Math.max(p.i0, Math.min(p.i1, ci))] - cum[p.i0]) / span));
    return p.x0 + (p.x1 - p.x0) * f;
  }
  return b[0] + (b[2] - b[0]) * (cum[ci] / tot);
}
// a stretch of a line (characters a..b) in world space, padded a little like a marker stroke
function worldRect(l, a, b2, fy, fx) {
  const b = (l.full || l).box;
  const x0 = xAt(l, a), x1 = xAt(l, b2);
  const w = R.pageRectWorld(l.side, [x0, b[1], x1, b[3]]);
  const h = w.y0 - w.y1, py = h * fy, px = Math.max(h * fx, 0.0008);
  return [w.x0 - px, w.y1 - py, w.x1 + px, w.y0 + py];   // min x, min y, max x, max y
}
let wordShown = null, wordNow = null, hlA = 0, hlOn = false;
function clearMarks() { if (hlOn) { R.setHighlight(null); hlOn = false; lastKey = ''; } wordShown = null; wordNow = null; hlA = 0; }
let lastDraw = performance.now(), lastKey = '';
function drawMarks() {
  const now = performance.now(), dt = Math.min(0.1, (now - lastDraw) / 1000); lastDraw = now;
  const it = S.cur;
  if (!S.on || !it || it.art || R.busy() || !it.times) { clearMarks(); return; }
  if (!S.src) return;                 // between two sentences: keep the marks where they are
  const k = R.settledSpread(), wi = currentWord();
  // the sentence: one band per line, only over the part of the line that belongs to it
  const bandsW = [];
  const big = l => /^[A-Z]$/.test((l.full || l).text);   // a drop cap: a giant first letter, not marked
  for (const l of it.lines) {
    if (l.k !== k || big(l)) continue;
    const ws = it.words.filter(w => w.line === l); if (!ws.length) continue;
    const off = l.cut || 0;
    bandsW.push(worldRect(l, ws[0].a + off, ws[ws.length - 1].b + off, 0.10, 0.10));
  }
  // the word being said glides along the line, and jumps when it changes line
  const w = it.words[wi]; let wr = null;
  if (w && w.line.k === k && !big(w.line)) {
    const l = w.line, off = l.cut || 0;
    wr = worldRect(l, w.a + off, w.b + off, 0.16, 0.16);
    if (!wordNow || !wordShown || wordShown.line !== l) wordNow = wr.slice();
    else { const f = 1 - Math.exp(-dt * 22); for (let i = 0; i < 4; i++) wordNow[i] += (wr[i] - wordNow[i]) * f; }
    wordShown = w;
  }
  hlA = Math.min(1, hlA + dt * 5);
  const key = bandsW.flat().concat(wr ? wordNow : [], hlA).map(v => v.toFixed(5)).join();
  if (key !== lastKey) { lastKey = key; R.setHighlight({ bands: bandsW, word: wr ? wordNow : null, a: hlA, wa: hlA }); }
  hlOn = true;
}
// Ready before you ask: once you settle on a spread, the voice quietly makes the first words of it (and of the
// column guided reading is on), so pressing Listen starts speaking straight away.
let warmK = -1, warmSince = 0, warmDone = '';
function prewarm(now) {
  if (S.on || BASIC || engine !== 'ready' || !MAG.text || R.busy()) return;
  const k = R.settledSpread(), st = guide.on && guide.spread === k ? guide.stops[guide.idx] : null;
  const key = k + ':' + (st ? guide.idx : '');
  if (key !== warmK) { warmK = key; warmSince = now; dropWarm(); return; }
  if (now - warmSince < 1500 || warmDone === key) return;
  warmDone = key;
  (async () => {
    const lines = await spreadLines(k); if (!lines.length) return;
    const r = cutSentences([...await tailBefore(k), ...lines], false);
    const starts = r.sentences.filter(ws => ws[0].line.k === k);
    const want = [starts[0]];
    // where you stopped last time on this spread, which is where Listen picks up
    let at = null; try { at = JSON.parse(store.get('mag.listen.' + MAG.id) || 'null'); } catch (e) {}
    if (at && at.k === k && !guide.on) want.unshift(r.sentences.find(ws => ws.some(w => w.line.page === at.page && Math.abs(w.line.box[1] - at.y) < 0.004)));
    if (st && st.kind === 'col') want.push(starts.find(ws => ws[0].line.side === st.side && ws[0].line.ri === st.ri));
    // the first words of each place, then the rest of the first place's opening sentences, so the voice has a lead
    const ok = want.filter(Boolean), first = ok[0], fi = r.sentences.indexOf(first);
    if (warmK !== key || S.on) return;     // moved on (or Listen started) while the text was read
    for (const ws of new Set(ok)) synth(sentenceOf(splitStart(ws)[0]).text, false, true);
    if (first) { const sp = splitStart(first); if (sp[1]) synth(sentenceOf(Object.assign(sp[1], { cont: true })).text, false, true); }
    for (const ws of r.sentences.slice(fi + 1, fi + 3)) synth(sentenceOf(ws).text, false, true);
  })();
}
function tick() {
  prewarm(performance.now());
  if (S.on) {
    watchUser(); follow(); drawMarks();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------- controls ----------
const barEl = $('listenBar');
// whatever is folded away can't be reached with Tab or by a screen reader either
function setInert() {
  barEl.inert = !S.on;
  for (const el of document.querySelectorAll('#bottom .bar :is(#bToc,#bGrid,#bRead,.prog,#bZoomOut,#bZoomIn,.zsep,.lookwrap,#bSound)')) el.inert = S.on;
}
setInert();
// a small note floats above the toolbar only when there is something to say (the voice downloading, a picture)
let hintT = 0, loadMsg = '', loadRing = null;
function status(t, o = {}) {
  const el = $('laHint'); clearTimeout(hintT);
  if (t) $('laStatus').textContent = t;
  el.classList.toggle('show', !!t && (S.on || !!o.force));
  if (t && o.ms) hintT = setTimeout(() => el.classList.remove('show'), o.ms);
}
// the ring round the play button: '' none, 'spin' working on it, 'prog' downloading (f = 0..1)
function ring(mode, f) { barEl.dataset.ring = mode || ''; if (mode === 'prog') barEl.style.setProperty('--ring', String(Math.round(f * 1000) / 10)); }
// in the voice menu: what the voice runs on and how fast this computer makes it
// The voice report: what this device actually does, on screen, so it can be sent in one screenshot or one copy.
// Turned on with ?ttsstats in the address (and stays on in this browser until ?ttsstats=0), since opening a
// magazine from the library drops the rest of the address.
const STATS_ON = (() => { const m = /[?&]ttsstats(=0)?\b/.exec(location.search); if (m) store.set('mag.ttsStats', m[1] ? '' : '1'); return store.get('mag.ttsStats') === '1'; })();
if (STATS_ON && navigator.getBattery) navigator.getBattery().then(b => { const f = () => { stats.power = b.charging ? "plugged in" : "on battery " + Math.round(b.level * 100) + "%"; }; f(); b.addEventListener("chargingchange", f); }).catch(() => {});
function report() {
  if (!STATS_ON) return;
  let el = document.getElementById('ttsStats');
  if (!el) {
    el = document.createElement('div'); el.id = 'ttsStats';
    el.style.cssText = 'position:fixed;left:10px;top:10px;z-index:99999;max-width:360px;padding:10px 12px;border-radius:10px;background:rgba(20,20,22,.88);color:#eee;font:12px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;pointer-events:auto;max-height:80vh;overflow:auto';
    const pre = document.createElement('div'); pre.className = 'body'; el.append(pre);
    const b = document.createElement('button'); b.textContent = 'Copy report'; b.style.cssText = 'margin-top:6px;font:inherit;padding:3px 8px;border-radius:6px;border:0;cursor:pointer;background:#eee;color:#111';
    b.onclick = e => { e.stopPropagation(); navigator.clipboard.writeText(el.querySelector('.body').textContent).then(() => { b.textContent = 'Copied'; setTimeout(() => b.textContent = 'Copy report', 1500); }, () => {}); };
    el.append(b); document.body.append(el);
  }
  const ready = pool.filter(x => x.ready).length, g = stats.gaps.filter(v => v > 400);
  const last = stats.made.map(([sp, mk, w, v]) => `  ${sp.toFixed(1)} s of speech made in ${mk.toFixed(1)} s (${(sp / mk).toFixed(2)}×)${ready > 1 ? ' w' + w : ''}${v === 0 ? ' (page hidden)' : ''}`).join('\n');
  el.querySelector('.body').textContent = [
    'Voice report',
    `isolated: ${self.crossOriginIsolated ? 'yes' : 'NO'} · cores: ${HC} · memory: ${navigator.deviceMemory || '?'} GB${stats.power ? ' · ' + stats.power : ''}`,
    `engine: ${BASIC ? "browser voice · " : ''}${engine} · ${S.device || '-'}${stats.gpu ? ' (' + stats.gpu + ')' : ''} · ${stats.model || '-'} · workers: ${ready}/${pool.length} (max ${MAXW}) × ${stats.threads || '-'} threads`,
    `voice ready in: ${stats.readyMs ? (stats.readyMs / 1000).toFixed(1) + ' s' : '-'} · asked for: ${WANT_DEVICE}`,
    `level check: ${stats.judge || '-'}${document.hidden ? ' · page hidden now' : ''}`,
    `speed, all workers: ${speedX() ? speedX().toFixed(2) + '× speech' : '-'}`,
    `gaps over 0.4 s: ${g.length} of ${stats.gaps.length} · silence ${(g.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s · longest ${(Math.max(0, ...stats.gaps) / 1000).toFixed(1)} s`,
    `sentences (all ${stats.made.length}):`, last || '  -',
    navigator.userAgent.replace(/^Mozilla\/5\.0 /, '')].join('\n');
}
if (STATS_ON) setInterval(report, 2000);
function info() {
  const el = $('laInfo'); if (!el) return;
  if (BASIC) {
    el.innerHTML = ''; el.append("Uses this browser's own voice: this device is too slow for the natural voice without pauses");
    if (self.WebAssembly) { const b = document.createElement('button'); b.className = 'laswitch'; b.textContent = 'Try the natural voice'; b.onclick = e => { e.stopPropagation(); store.set('mag.ttsNatural', '1'); useBasic(false); }; el.append(b); }
    return;
  }
  if (engine !== 'ready') { el.textContent = ''; return; }
  const n = pool.filter(x => x.ready).length, th = stats.threads || 1;
  const where = S.device === 'webgpu' ? 'the graphics card' : `the processor (${n > 1 ? n + ' × ' : ''}${th} core${th > 1 ? 's' : ''})`;
  const x = speedX();
  el.innerHTML = '';
  el.append(`Runs on ${where}` + (!x ? "" : x >= 1.05 ? ` · ${x >= 10 ? Math.round(x) : x.toFixed(1)}× faster than speech` : x > 0.95 ? " · about as fast as speech" : ` · ${x.toFixed(1)}× the speed of speech`));
  // where there is a graphics card, it can be tried (or left) by hand
  if ('gpu' in navigator && !MOBILE) {
    const b = document.createElement('button'); b.className = 'laswitch';
    b.textContent = S.device === 'webgpu' ? 'Use the processor' : 'Try the graphics card';
    b.onclick = e => { e.stopPropagation(); switchDevice(S.device === 'webgpu' ? 'wasm' : 'webgpu'); };
    el.append(b);
  }
}
function switchDevice(d) {
  store.set('mag.ttsDevice2', d); WANT_DEVICE = d; S.device = '';
  // hold the place and stop playback first, so nothing below reads as a failed sentence and skips ahead
  const it = S.cur, wi = S.on ? currentWord() : 0;
  S.epoch++; stopSource();
  for (const x of pool) x.w.terminate(); pool.length = 0; jobs.length = 0; engine = 'off';
  for (const k of [...inflight.keys()]) settle(k, null);
  for (const r of waiting.values()) r(null); waiting.clear();
  memo.clear(); pace.mpc = 0; stats.since = stats.made.length;
  info(); startEngine();
  // the sound kept from the other device goes too, or a faulty graphics card's recordings would keep playing
  sayCache.clear().then(() => restartHere(it, wi));
}
function setPlayIcon(playing) {
  barEl.classList.toggle('playing', playing);
  $('laPlay').setAttribute('aria-label', playing ? 'Pause (Space)' : 'Play (Space)');
  $('bListen').setAttribute('aria-pressed', String(S.on));
  if ('mediaSession' in navigator) try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch (e) {}
}
let warned = false;
function open() {
  // the voice has crashed this browser more than once: say so first; pressing Listen again still tries
  if (CRASHES >= 2 && !warned && engine === 'off') { warned = true; flashNote('Last time the voice needed more memory than this browser allows. Press Listen again to try anyway.'); return; }
  if (!MAG.text) { flashNote('There is no text in this one for the voice to read.'); return; }
  S.on = true; document.body.classList.add('listening'); store.set('mag.ttsUsed', '1'); setInert();
  startEngine();
  if (engine === 'loading') { status(loadMsg); ring(loadRing != null ? 'prog' : 'spin', loadRing); }
  let at = null; try { at = JSON.parse(store.get('mag.listen.' + MAG.id) || 'null'); } catch (e) {}
  play(at && at.k === R.targetSpread() && !guide.on ? at : null);
}
function close() {
  S.on = false; S.playing = false; resetList(); clearMarks();
  if (mediaEl) mediaEl.pause();
  document.body.classList.remove('listening'); setInert(); setPlayIcon(false); setMenu(false); status(''); ring('');
}
function play(at) {
  audio().resume();
  S.playing = true; setPlayIcon(true);
  if (S.src) { status(''); return; }
  // where to start: the sentence you paused on, the spot you left last time, the column you're on, or the top of the spread
  const k = R.targetSpread(), it = S.list[S.idx];
  if (it && !it.art && it.k0 <= k && it.k >= k) {
    const l = it.lines.find(x => x.k === k) || it.lines[0], ss = R.stopsForSpread(k);
    // a caption resumes on its picture, not on a column
    const fi = it.figStop ? ss.findIndex(x => x.kind === 'fig' && (x.r === it.figStop || (x.twin && x.twin.r === it.figStop))) : -1;
    const idx = Math.max(0, fi >= 0 ? fi : stopIndexFor(l, ss));
    if (!guide.on || guide.spread !== k || guide.idx !== idx) R.guideStart(k, idx);
    S.back = it.k0 < k;                 // the sentence starts over on the page before: turn back to it
    S.expect = { k, idx: guide.idx }; playNext(); return;
  }
  if (!guide.on || guide.spread !== k) R.guideStart(k, 0);
  S.expect = { k, idx: guide.idx };
  seekTo(k, guide.stops[guide.idx], at);
}
function pause(msg) {
  S.playing = false; setPlayIcon(false); S.endAt = 0;   // a pause you chose is not a gap
  stopSource();            // the paused sentence starts over on play; the ones made ahead are kept
  if (mediaEl) mediaEl.pause();
  status(msg || '', { ms: 3000 }); ring(''); clearMarks();
}
function toggle() { if (!S.on) open(); else if (S.playing) pause(); else play(); }
function skip(dir) {
  if (!S.on || !S.list.length) return;
  const into = S.src ? nowT() : 0;
  stopSource();
  S.back = true;
  if (dir < 0 && into < 1.2) S.idx = Math.max(0, S.idx - 1);   // a tap goes back one; later in a sentence it starts it again
  else if (dir > 0) S.idx = Math.min(S.list.length, S.idx + 1);
  S.cur = null; S.epoch++;
  for (let i = 0; i < S.idx; i++) drop(S.list[i]);
  if (!S.playing) { S.playing = true; setPlayIcon(true); audio().resume(); }
  playNext();
}
function restartHere(it = S.cur, wi = currentWord()) {   // voice or speed changed: carry on from the word being said, in the new voice
  if (!S.on) return;
  S.epoch++; cancelAll(); freeStale(); stopSource();
  S.back = true;                     // the words may begin on the spread before: let the page turn back
  for (const x of S.list) { x.job = null; x.res = null; x.times = null; }
  if (it && !it.art && S.list[S.idx] === it) quickStart(S.idx, it.words.slice(Math.max(0, wi)));
  if (S.playing) { ring('spin'); playNext(); }
}
function flashNote(t) { status(t, { ms: 2800, force: true }); }
function mediaMeta(it) {
  if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
  const p = it.lines[0].page;
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: MAG.title || 'Magazine', artist: `Page ${MAG.label ? MAG.label(p) : p}`, album: 'Read aloud', artwork: MAG.cover ? [{ src: MAG.cover, sizes: '512x512' }] : [] }); } catch (e) {}
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession, h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) {} };
  h('play', () => { if (!S.on) open(); else play(); });
  h('pause', () => pause());
  h('previoustrack', () => skip(-1)); h('nexttrack', () => skip(1));
}

$('bListen').onclick = () => { if (!S.on) open(); else close(); };
// get the voice ready before it is asked for: on pointing at Listen, and soon after opening for people who listen
$('bListen').addEventListener('pointerenter', e => { if (MAG.text && e.pointerType === 'mouse' && !CRASHED && CRASHES < 2) startEngine(); });
if (store.get('mag.ttsUsed') && MAG.text && !CRASHED && CRASHES < 2 && !MOBILE) (window.requestIdleCallback || setTimeout)(() => startEngine(), { timeout: 4000 });
$('laPlay').onclick = () => { if (S.playing) pause(); else play(); };
$('laBack').onclick = () => skip(-1);
$('laFwd').onclick = () => skip(1);
const sp = $('laSpeed'); sp.value = opts.speed;
const showSpeed = v => { $('laSpeedV').textContent = (+v).toFixed(2).replace(/0$/, '') + '×'; };
showSpeed(opts.speed);
sp.oninput = () => showSpeed(sp.value);
sp.onchange = () => { opts.speed = +sp.value; store.set('mag.ttsSpeed', String(opts.speed)); restartHere(); };
const menu = $('laVoices'), vlist = $('laVoiceList'), vbtn = $('laVoiceBtn');
vlist.innerHTML = VOICES.map(v => `<button role="menuitemradio" data-v="${v[0]}" aria-checked="${v[0] === opts.voice}"><b>${v[1]}</b><small>${v[2]}</small></button>`).join('');
const setVoiceName = () => { const v = VOICES.find(v => v[0] === opts.voice); $('laVoiceName').textContent = BASIC ? 'Browser voice' : v[1]; };
setVoiceName();
const setMenu = o => {
  if (o) { info(); const b = vbtn.getBoundingClientRect(), f = $('bottom').getBoundingClientRect(); menu.style.left = Math.round(b.left + b.width / 2 - f.left) + 'px'; }
  menu.hidden = !o; vbtn.setAttribute('aria-expanded', String(o));
};
vbtn.onclick = e => { e.stopPropagation(); setMenu(menu.hidden); };
// picking a voice keeps the menu open, so voices can be tried one after another
vlist.onclick = e => {
  const b = e.target.closest('[data-v]'); if (!b || b.dataset.v === opts.voice) return;
  opts.voice = b.dataset.v; store.set('mag.voice', opts.voice); setVoiceName();
  for (const x of vlist.children) x.setAttribute('aria-checked', String(x.dataset.v === opts.voice));
  restartHere();
};
addEventListener('click', e => { if (!menu.hidden && !e.target.closest('#laVoices,#laVoiceBtn')) setMenu(false); });
// while listening, keys work like a player: Space pauses, ← → a sentence, ↑ ↓ a column, Esc stops
addEventListener('keydown', e => {
  if (!S.on || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (R.anyPanel() || (window.LIB && LIB.isOpen && LIB.isOpen())) return;
  const k = e.key;
  if (k === ' ') { e.preventDefault(); e.stopImmediatePropagation(); S.playing ? pause() : play(); }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); e.stopImmediatePropagation(); skip(k === 'ArrowLeft' ? -1 : 1); }
  else if (k === 'ArrowDown' || k === 'ArrowUp') {
    e.preventDefault(); e.stopImmediatePropagation();
    if (!guide.on) R.guideStart(R.targetSpread(), 0);
    const ni = guide.idx + (k === 'ArrowDown' ? 1 : -1);
    if (!S.playing) { S.playing = true; setPlayIcon(true); audio().resume(); }
    if (ni >= 0 && ni < guide.stops.length) { guide.idx = ni; R.applyStop(guide.stops[ni]); S.expect = { k: guide.spread, idx: ni }; seekTo(guide.spread, guide.stops[ni]); }
    else if (k === 'ArrowDown') R.flip(1);
  }
  else if (k === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (!menu.hidden) setMenu(false); else close(); }
}, true);
addEventListener('resize', () => { if (S.on) S.expect = guide.on ? { k: guide.spread, idx: guide.idx } : null; });

// test hook (?ttsdebug): voice every sentence of spreads k0..k1 and hand back text + sound, to check the voice by ear or by machine
if (DEBUG) {
  let dumpItems = [];
  window.READ_DUMP = async (k0, k1, lim) => {
    resetList(); S.built = k0 - 1;
    for (let k = k0; k <= k1; k++) await buildFrom(k);
    dumpItems = S.list.filter(x => !x.art);
    if (lim) dumpItems = dumpItems.flatMap(it => pieces(it, splitLong(it.words, lim)));
    return dumpItems.map(it => it.text);
  };
  window.READ_SAY = async i => { const r = await synth(dumpItems[i].text).p; return r ? { voice: r.voice, sr: r.sr, ms: r.ms, pcm: b64(r.pcm) } : null; };
  const b64 = f => { const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
}
window.READ = { list: () => S.list.map(x => x.fig ? '[PICTURE ' + x.hold + 's]' : x.figStop ? '[CAPTION] ' + x.text.slice(0, 50) : x.art ? '[ART]' : x.text.slice(0, 50)), stream: () => (audio(), sink && sink.stream), readyAhead: () => S.list.slice(S.idx).filter(x => x.res).length, toggle, open, close, play, pause, skip, state: () => { const wi = currentWord(); return { on: S.on, playing: S.playing, engine, device: S.device, idx: S.idx, n: S.list.length, text: S.cur && S.cur.text, word: S.cur && S.cur.words && wi >= 0 ? S.cur.words[wi].s : null, voice: S.cur && S.cur.res && S.cur.res.voice, ms: S.cur && S.cur.res && S.cur.res.ms, spread: R.targetSpread(), guide: guide.idx }; } };
}
