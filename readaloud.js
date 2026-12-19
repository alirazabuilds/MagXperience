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
const WANT_DEVICE = /[?&]tts=wasm\b/.test(location.search) ? 'wasm' : 'auto';

// ---------- the voice engine (workers) ----------
// One worker on a graphics card. Without one, a few workers share the sentences, one per spare core.
let engine = 'off';                          // off | loading | ready | error
const pool = [], jobs = [], waiting = new Map();
let jobSeq = 0;
function spawn(first) {
  const w = new Worker('tts-worker.js', { type: 'module' });
  const slot = { w, busy: null, ready: false, t0: performance.now() };
  w.onmessage = e => {
    const m = e.data;
    if (m.type === 'progress') { if (first && engine === 'loading' && m.total > 4e6) { status(`Downloading the voice, just this once · ${Math.round(m.loaded / 1048576)} of ${Math.round(m.total / 1048576)} MB`); bar(m.loaded / m.total); } }
    else if (m.type === 'ready') {
      slot.ready = true; if (!first) pace.start = pace.start * 0.5 + (performance.now() - slot.t0) * 0.5; if (DEBUG) console.log('[tts] worker ready in', Math.round(performance.now() - slot.t0), 'ms', m.device, self.crossOriginIsolated ? 'isolated' : 'one thread');
      if (first) {
        engine = 'ready'; S.device = m.device; bar(0); if (S.on && !S.src) status(S.playing ? 'Starting…' : 'Ready');
        if (m.device === 'wasm') {
          // cross-origin isolated, one worker already uses several cores; otherwise a few single-core workers share the work
          const hc = navigator.hardwareConcurrency || 4;
          const extra = self.crossOriginIsolated ? (hc >= 8 ? 1 : 0) : Math.max(0, Math.min(2, Math.floor(hc / 2) - 1));
          for (let i = 0; i < extra; i++) spawn(false);
        }
      }
      dispatch();
    }
    else if (m.type === 'error') {
      if (!first) { w.terminate(); pool.splice(pool.indexOf(slot), 1); return; }
      engineFailed('The voice could not load. Check the connection, then press play to try again.');
    }
    else if (m.type === 'audio' || m.type === 'fail') {
      if (m.ms && slot.busyLen) { const v = m.ms / slot.busyLen; pace.mpc = pace.mpc ? pace.mpc * 0.7 + v * 0.3 : v; }
      if (DEBUG && m.pcm) console.log('[tts] made', (m.pcm.length / m.sr).toFixed(1), 's of speech in', Math.round(m.ms), 'ms');
      slot.busy = null;
      const r = waiting.get(m.id); if (r) { waiting.delete(m.id); r(m.type === 'audio' ? m : null); }
      dispatch();
    }
  };
  w.onerror = () => { if (first) engineFailed('The voice could not start in this browser.'); };
  w.postMessage({ type: 'load', device: first ? WANT_DEVICE : 'wasm' });
  pool.push(slot);
  return slot;
}
// The first worker failed: stop everything, and forget every queued sentence so a retry voices them again.
function engineFailed(msg) {
  engine = 'error'; for (const x of pool) x.w.terminate(); pool.length = 0; jobs.length = 0;
  for (const it of S.list) if (!it.res) it.job = null;
  for (const r of waiting.values()) r(null); waiting.clear();
  S.playing = false; setPlayIcon(false);
  status(msg);
}
function startEngine() {
  if (pool.length) return;
  engine = 'loading'; status('Getting the voice ready…');
  spawn(true);
}
function dispatch() {
  for (const slot of pool) {
    if (!jobs.length) return;
    if (slot.busy || (!slot.ready && pool.indexOf(slot) > 0)) continue;
    const j = jobs.shift(); slot.busy = j.id; slot.busyAt = performance.now(); slot.busyLen = j.text.length;
    slot.w.postMessage({ type: 'gen', id: j.id, text: j.text, voice: j.voice, speed: j.speed, device: WANT_DEVICE });
  }
}
function synth(text, now) {          // now: the sentence the listener is waiting for goes to the front
  startEngine();
  const id = ++jobSeq;
  const p = new Promise(res => waiting.set(id, res));
  jobs[now ? 'unshift' : 'push']({ id, text, voice: opts.voice, speed: opts.speed });
  dispatch();
  return { id, p };
}
// a queued sentence nobody needs any more (skipped past): take it out of the queue before a worker starts it
function drop(it) {
  if (!it.job || it.res) return;
  const q = jobs.findIndex(j => j.id === it.job.id);
  if (q >= 0) { jobs.splice(q, 1); const r = waiting.get(it.job.id); waiting.delete(it.job.id); if (r) r(null); }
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
    slot.w.terminate(); pool.splice(pool.indexOf(slot), 1); spawn(false);
  }
}
function cancelAll() {
  jobs.length = 0;
  for (const r of waiting.values()) r(null); waiting.clear();
}

// ---------- the text of a spread, in reading order ----------
const pageCache = new Map();
function pageLines(p) {
  if (!pageCache.has(p)) pageCache.set(p, Promise.resolve(MAG.text ? MAG.text(p) : null).catch(() => null));
  return pageCache.get(p);
}
// lines of one spread that fall inside its reading columns, column by column
async function spreadLines(k) {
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
      return { box: [l.x0 / t.W, l.y0 / t.H, l.x1 / t.W, l.y1 / t.H], text, pieces };
    }).filter(l => l.text);
    const used = new Set();
    regs.forEach((r, ri) => {
      const mine = ls.filter(l => {
        if (used.has(l)) return false;
        const cx = (l.box[0] + l.box[2]) / 2, cy = (l.box[1] + l.box[3]) / 2;
        return cx >= r[0] - 0.01 && cx <= r[2] + 0.01 && cy >= r[1] - 0.006 && cy <= r[3] + 0.006;
      }).sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
      for (const l of mine) { used.add(l); out.push({ k, side, ri, page, box: l.box, text: l.text, pieces: l.pieces }); }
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
  let drop = false;
  for (const l of lines) {
    const t = l.text;
    if (text) {
      if (drop) {}                                       // a drop cap runs straight into its word
      else if (/[-‐]$/.test(text) && /^[a-z]/.test(t)) { text = text.replace(/[-‐]$/, ''); words[words.length - 1].join = true; }
      else if (!/[—\/]$/.test(text)) text += ' ';
    }
    drop = /^[A-Z]$/.test(t);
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
    if (ws.length) for (const piece of splitLong(ws)) out.push(piece);
  }
  return { sentences: out, tail, cutAt };
}
// very long sentences are read in two or three breaths, so the voice starts sooner
function splitLong(ws, limit = 280, hard) {
  const len = ws.reduce((s, w) => s + w.s.length + 1, 0);
  if (len <= limit || ws.length < 12) return [ws];
  let best = -1, bd = 1e9;
  for (let i = 4; i < ws.length - 4; i++) if (/[;:,—–)]$/.test(ws[i].s)) { const d = Math.abs(i - ws.length / 2); if (d < bd) { bd = d; best = i + 1; } }
  if (best < 0 && hard) best = Math.round(ws.length / 2);   // no breath to cut at: cut in the middle
  if (best < 0) return [ws];
  return [...splitLong(ws.slice(0, best), limit, hard), ...splitLong(ws.slice(best), limit, hard)];
}
// How fast this computer makes speech, learnt as it goes: ms of work per character, and how long a worker takes to start.
// About 65 ms a character is real time. On a slow machine sentences are voiced in shorter phrases so the voice never waits.
const pace = { mpc: 0, start: 4000 };
function phraseLimit() { const r = pace.mpc / 65; return !pace.mpc || r < 0.35 ? 280 : r < 0.6 ? 170 : 100; }
function fitToSpeed(i) {
  const it = S.list[i]; if (!it || it.art || it.job || it.res) return;
  const lim = phraseLimit(); if (it.text.length <= lim) return;
  const parts = splitLong(it.words, lim, lim < 280);
  if (parts.length > 1) S.list.splice(i, 1, ...parts.map(ws => like(it, sentenceOf(ws))));
}
// a piece cut from an item keeps what it belongs to (a caption keeps its picture)
function like(src, it) { if (src && src.figStop) it.figStop = src.figStop; return it; }
function sentenceOf(ws) {
  let text = '';
  ws.forEach((w, i) => { text += w.join ? w.s.replace(/[-‐]$/, '') : w.s; if (i < ws.length - 1 && !w.join) text += ' '; });
  const lines = []; for (const w of ws) if (!lines.includes(w.line)) lines.push(w.line);
  return { text: speakable(text), words: ws.map(w => ({ ...w, wt: sayWeight(w.s), pause: w.join ? 0 : PAUSE(w.s) })), lines, k: lines[lines.length - 1].k, k0: lines[0].k };
}
function speakable(t) {
  t = t.replace(/\b([A-Za-z])([a-z]+[A-Z][A-Za-z]*)\b/g, (w, a, b) => a + b.toLowerCase())   // small caps that came out as "ReseaRcheRs"
    .replace(/\b[A-Z][A-Z'’]+(?:[\s,]+[A-Z][A-Z'’]*){2,}\b/g, w => w.toLowerCase());   // CAPITAL LEAD-INS, said normally
  return t.replace(/(\d)\s*[–-]\s*(\d)/g, '$1 to $2').replace(/\s*[—–]\s*/g, ', ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/\s+([,.;:!?])/g, '$1').replace(/,\s*,/g, ',').replace(/^[,\s]+/, '').replace(/\s+/g, ' ').trim();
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
  while (S.on && S.list.length - S.idx < AHEAD + 1 && S.built < R.LAST && !S.building) {
    S.building = true;
    try { await buildFrom(S.built + 1); } finally { if (gen === S.gen) S.building = false; }
    if (gen !== S.gen) return;      // a jump started a new playlist meanwhile: leave it alone
  }
  for (let i = S.idx; i < Math.min(S.list.length, S.idx + AHEAD); i++) {   // a few sentences made ahead of the voice
    fitToSpeed(i);
    const it = S.list[i]; if (it.art || it.job) continue;
    it.job = synth(it.text);
  }
}
function resetList() {
  S.epoch++; S.gen++; cancelAll(); stopSource();
  S.list = []; S.idx = 0; S.tail = []; S.built = -1; S.building = false; S.seeking = false; S.cur = null;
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
  const ws = rest || it.words;
  if (ws.length < 9) { if (rest) S.list.splice(i, 1, like(it, sentenceOf(ws))); return; }
  // cut at the first breath (comma, dash) within the first few words; failing that, after ~6 words
  let cut = -1;
  for (let j = 2; j < Math.min(ws.length - 3, 11); j++) if (ws[j].pause) { cut = j + 1; break; }
  if (cut < 0 && ws.length > 14) cut = 6;
  if (cut < 0) { if (rest) S.list.splice(i, 1, like(it, sentenceOf(ws))); return; }
  S.list.splice(i, 1, like(it, sentenceOf(ws.slice(0, cut))), like(it, sentenceOf(ws.slice(cut))));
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
    S.cur = it; status(it.fig ? 'Looking at the picture…' : 'A spread of pictures…');
    setTimeout(() => { if (ep !== S.epoch || !S.playing || S.cur !== it) return; S.idx++; S.cur = null; playNext(); }, it.fig ? it.hold * 1000 : 2600);
    return;
  }
  if (it.res && (it.res.voice !== opts.voice || it.res.speed !== opts.speed)) { it.res = null; it.job = null; }   // never another voice
  if (!it.job) { fitToSpeed(S.idx); it = S.list[S.idx]; it.job = synth(it.text, true); }
  if (!it.res) {
    if (engine === 'ready') status('…');
    const r = await it.job.p; if (ep !== S.epoch) return;
    if (r && (r.voice !== opts.voice || r.speed !== opts.speed)) { it.job = null; playNext(); return; }
    if (r) { it.res = r; it.times = align(it, r.pcm, r.sr); }
    else it.job = null;
  }
  if (!S.playing || ep !== S.epoch || S.src) return;
  if (!it.res) { if (engine === 'error') return; S.idx++; playNext(); return; }   // could not be voiced: skip it
  const c = audio();
  const buf = c.createBuffer(1, it.res.pcm.length, it.res.sr); buf.copyToChannel(it.res.pcm, 0);
  const src = c.createBufferSource(); src.buffer = buf; src.connect(out());
  // if the browser won't let the media element play, fall back to plain speakers (no media keys)
  if (sink && mediaEl.paused) mediaEl.play().catch(() => { if (!sink) return; try { src.disconnect(); src.connect(c.destination); } catch (e) {} sink = null; });
  const lag = sink ? 0.03 : 0;                       // the media element adds a little delay
  S.src = src; S.cur = it; S.t0 = c.currentTime + 0.05 + lag; S.dur = buf.duration;
  src.onended = () => {
    if (S.src !== src) return; S.src = null; S.idx++;
    // keep the sound of only the last few sentences; going further back makes it again
    for (let i = S.idx - 4; i >= 0 && (S.list[i].res || S.list[i].job); i--) { const o = S.list[i]; o.res = null; o.job = null; o.times = null; }
    playNext();
  };
  src.start(c.currentTime + 0.05);
  remember(it); status(nowText()); mediaMeta(it);
}
function nowText() { const v = VOICES.find(v => v[0] === opts.voice); return `${v ? v[1] : ''} is reading`; }
function finish() { S.playing = false; setPlayIcon(false); status('That was the last page.'); clearMarks(); }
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
  for (const l of it.lines) {
    if (l.k !== k) continue;
    const ws = it.words.filter(w => w.line === l); if (!ws.length) continue;
    const off = l.cut || 0;
    bandsW.push(worldRect(l, ws[0].a + off, ws[ws.length - 1].b + off, 0.10, 0.10));
  }
  // the word being said glides along the line, and jumps when it changes line
  const w = it.words[wi]; let wr = null;
  if (w && w.line.k === k) {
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
function tick() {
  if (S.on) {
    watchUser(); follow(); drawMarks();
    if (S.src && S.dur) bar(Math.max(0, Math.min(1, nowT() / S.dur)));
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------- controls ----------
const barEl = $('listenBar');
function status(t) { $('laStatus').textContent = t; }
function bar(f) { $('laProg').style.width = (f * 100) + '%'; }
function setPlayIcon(playing) {
  barEl.classList.toggle('playing', playing);
  $('laPlay').setAttribute('aria-label', playing ? 'Pause (Space)' : 'Play (Space)');
  $('bListen').setAttribute('aria-pressed', String(S.on));
  if ('mediaSession' in navigator) try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch (e) {}
}
function open() {
  if (!MAG.text) { flashNote('There is no text in this one for the voice to read.'); return; }
  S.on = true; barEl.hidden = false; document.body.classList.add('listening'); store.set('mag.ttsUsed', '1');
  requestAnimationFrame(() => barEl.classList.add('show'));
  startEngine();
  let at = null; try { at = JSON.parse(store.get('mag.listen.' + MAG.id) || 'null'); } catch (e) {}
  play(at && at.k === R.targetSpread() && !guide.on ? at : null);
}
function close() {
  S.on = false; S.playing = false; resetList(); clearMarks();
  if (mediaEl) mediaEl.pause();
  barEl.classList.remove('show'); document.body.classList.remove('listening'); setPlayIcon(false);
  setTimeout(() => { if (!S.on) barEl.hidden = true; }, 300);
}
function play(at) {
  audio().resume();
  S.playing = true; setPlayIcon(true);
  if (S.src) { status(nowText()); return; }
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
  S.playing = false; setPlayIcon(false);
  stopSource();            // the paused sentence starts over on play; the ones made ahead are kept
  if (mediaEl) mediaEl.pause();
  status(msg || 'Paused'); clearMarks();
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
function restartHere() {             // voice or speed changed: carry on from the word being said, in the new voice
  if (!S.on) return;
  const it = S.cur, wi = currentWord();
  S.epoch++; cancelAll(); freeStale(); stopSource();
  S.back = true;                     // the words may begin on the spread before: let the page turn back
  for (const x of S.list) { x.job = null; x.res = null; x.times = null; }
  if (it && !it.art && S.list[S.idx] === it) quickStart(S.idx, it.words.slice(Math.max(0, wi)));
  if (S.playing) { status('…'); playNext(); }
}
function flashNote(t) { status(t); barEl.hidden = false; barEl.classList.add('show'); setTimeout(() => { if (!S.on) { barEl.classList.remove('show'); setTimeout(() => barEl.hidden = true, 300); } }, 2600); }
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
$('bListen').addEventListener('pointerenter', () => { if (MAG.text) startEngine(); });
if (store.get('mag.ttsUsed') && MAG.text) (window.requestIdleCallback || setTimeout)(() => startEngine(), { timeout: 4000 });
$('laPlay').onclick = () => { if (S.playing) pause(); else play(); };
$('laBack').onclick = () => skip(-1);
$('laFwd').onclick = () => skip(1);
$('laClose').onclick = close;
const sp = $('laSpeed'); sp.value = opts.speed;
const showSpeed = v => { $('laSpeedV').textContent = (+v).toFixed(2).replace(/0$/, '') + '×'; };
showSpeed(opts.speed);
sp.oninput = () => showSpeed(sp.value);
sp.onchange = () => { opts.speed = +sp.value; store.set('mag.ttsSpeed', String(opts.speed)); restartHere(); };
const menu = $('laVoices'), vlist = $('laVoiceList'), vbtn = $('laVoiceBtn');
vlist.innerHTML = VOICES.map(v => `<button role="menuitemradio" data-v="${v[0]}" aria-checked="${v[0] === opts.voice}"><b>${v[1]}</b><small>${v[2]}</small></button>`).join('');
const setVoiceName = () => { const v = VOICES.find(v => v[0] === opts.voice); $('laVoiceName').textContent = v[1]; };
setVoiceName();
const setMenu = o => { menu.hidden = !o; vbtn.setAttribute('aria-expanded', String(o)); };
vbtn.onclick = e => { e.stopPropagation(); setMenu(menu.hidden); };
// picking a voice keeps the menu open, so voices can be tried one after another
vlist.onclick = e => {
  const b = e.target.closest('[data-v]'); if (!b || b.dataset.v === opts.voice) return;
  opts.voice = b.dataset.v; store.set('mag.voice', opts.voice); setVoiceName();
  for (const x of vlist.children) x.setAttribute('aria-checked', String(x.dataset.v === opts.voice));
  restartHere();
};
addEventListener('click', e => { if (!menu.hidden && !e.target.closest('.lavoice')) setMenu(false); });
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

window.READ = { list: () => S.list.map(x => x.fig ? '[PICTURE ' + x.hold + 's]' : x.figStop ? '[CAPTION] ' + x.text.slice(0, 50) : x.art ? '[ART]' : x.text.slice(0, 50)), stream: () => (audio(), sink && sink.stream), readyAhead: () => S.list.slice(S.idx).filter(x => x.res).length, toggle, open, close, play, pause, skip, state: () => { const wi = currentWord(); return { on: S.on, playing: S.playing, engine, device: S.device, idx: S.idx, n: S.list.length, text: S.cur && S.cur.text, word: S.cur && S.cur.words && wi >= 0 ? S.cur.words[wi].s : null, voice: S.cur && S.cur.res && S.cur.res.voice, ms: S.cur && S.cur.res && S.cur.res.ms, spread: R.targetSpread(), guide: guide.idx }; } };
}
