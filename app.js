/* Magazine reader: WebGL page-curl engine + reader UI. No dependencies. */
{
'use strict';

// ---------- Magazine data (from the library: the built-in issue or one you added) ----------
const MAG = window.MAG;
const N_PAGES = MAG.n, N_SHEETS = N_PAGES / 2, N_SPREADS = N_SHEETS + 1, LAST = N_SHEETS;
const PAGE_W = 1, PAGE_H = MAG.h;               // world units: page width = 1
let TOC = MAG.toc || [];
let KIND = MAG.kind || 'magazine';            // magazine, book or paper: changes the words and a few reading habits
const TH = MAG.thumbs;                          // thumbnail sprite: { url, cols, w, h }
const spreadOfPage = p => Math.floor(p / 2);           // pdf page -> spread index
const pagesOfSpread = k => [k > 0 ? 2 * k : 0, k < LAST ? 2 * k + 1 : 0];
const sheetFront = s => 2 * s + 1, sheetBack = s => 2 * s + 2;

// ---------- DOM ----------
const $ = id => document.getElementById(id);
const canvas = $('gl');
const REC = /[?&]rec\b/.test(location.search);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- WebGL setup ----------
const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: REC });
if (!gl) { document.body.innerHTML = '<p style="padding:40px;font:16px system-ui;color:#eee">This reader needs WebGL 2, which this browser does not provide.</p>'; throw new Error('no webgl2'); }
const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
const maxAniso = aniso ? Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;

function compile(vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type); gl.shaderSource(s, '#version 300 es\nprecision highp float;\n' + src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace('[0]', '')] = gl.getUniformLocation(p, info.name); }
  return { p, u };
}

// Shared GLSL: lighting + gutter shading
const GLSL_COMMON = `
uniform vec3 uCam;
const vec3 LIGHT = normalize(vec3(-0.35, 0.55, 1.0));
const float GUTTER = 0.30;                       // spine shadow strength
const vec3 WARM = vec3(1.0, 0.978, 0.946);       // page tone: 16% warmer, full brightness
float gutter(float s){ // s = distance from spine in page widths
  return 1.0 - GUTTER*(0.72*exp(-s/0.022) + 0.28*exp(-s/0.10)) + 0.02*exp(-pow((s-0.05)/0.03,2.0));
}
vec3 light(vec3 col, vec3 N, vec3 P, float gloss){
  float d = dot(N, LIGHT) / LIGHT.z;
  float k = 0.52 + 0.48*clamp(d, -0.2, 1.25);
  vec3 V = normalize(uCam - P);
  vec3 H = normalize(LIGHT + V);
  float sp = pow(max(dot(N, H), 0.0), 48.0) * gloss;
  return col * k + vec3(sp);
}
// sin-free hash: stays exact on every GPU (sin of big numbers turns blocky on many laptops)
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 w = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), w.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), w.x), w.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a*vnoise(p); p = p*2.03 + 1.7; a *= 0.5; } return s; }

uniform vec3 uMode;    // x candlelight, y sunday-morning sun, z newsprint
uniform float uNight;  // night reading: dim, warm paper with dark ink (never inverted)
vec3 nightPaper(vec3 c){
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  vec3 warm = mix(vec3(l), c, 0.70) * vec3(1.0, 0.85, 0.64);   // less blue, calmer colour
  return warm * 0.60 + vec3(0.016, 0.012, 0.008);               // paper ~ soft amber grey, ink stays near black
}
uniform float uTime; uniform vec3 uFlick;   // seconds; candle flicker (intensity, dx, dy)
// Candlelight: one small warm flame above the top-left of the book, everything else falls into the dark
vec3 candleLight(vec3 P, vec3 N){
  vec3 L = vec3(-0.70 + uFlick.y, 0.95 + uFlick.z, 1.05) - P;
  float d = length(L), lam = max(dot(N, L / d), 0.0);
  float irr = lam / (1.0 + d * d * 0.95);
  return vec3(1.0, 0.80, 0.58) * (0.06 + 2.6 * irr * uFlick.x);
}
// Sunday morning: low sun through a window with blinds and a tree outside
float sunLit(vec2 p){
  vec2 q = vec2(dot(p, vec2(0.84, 0.54)), dot(p, vec2(-0.54, 0.84)));
  float slat = fract(q.y / 0.23 + 0.3);
  float soft = 0.07 + 0.05 * smoothstep(-1.0, 1.5, q.x);        // shadows soften with distance from the sill
  float blinds = smoothstep(0.0, soft, slat) * (1.0 - smoothstep(0.70 - soft, 0.70 + soft * 0.4, slat));
  float mull = smoothstep(0.025, 0.07, abs(fract(q.x / 1.6 + 0.37) - 0.5) * 1.6);
  vec2 lp = p * 1.9 + vec2(sin(uTime * 0.31) * 0.07 + sin(uTime * 0.83) * 0.02, cos(uTime * 0.23) * 0.05);
  float lv = vnoise(lp + 3.1) * 0.6 + vnoise(lp * 2.3 + 7.7) * 0.3 + vnoise(lp * 5.1 + 1.3) * 0.1;
  float leaf = smoothstep(0.50, 0.62, lv) * smoothstep(-0.2, 1.1, p.x + p.y * 0.7);
  float win = smoothstep(-1.9, -0.9, q.x) * (1.0 - smoothstep(1.3, 2.3, q.x)) * smoothstep(-1.4, -0.6, q.y) * (1.0 - smoothstep(0.9, 1.7, q.y));
  return blinds * mull * (1.0 - leaf * 0.8) * win;
}
vec3 sunColor(float lit){ return mix(vec3(0.80, 0.81, 0.85), vec3(1.10, 1.045, 0.95), lit); }
`;

// Static page / turning page share fragment code
const PAGE_FS = `
${GLSL_COMMON}
uniform sampler2D uTexA, uTexB; uniform vec4 uHasA, uHasB; // x: has texture
uniform sampler2D uShadow; uniform vec4 uShadowRect;      // xy min, zw size
uniform float uDir;
uniform vec4 uFocus; uniform float uFocusAmt;   // reading spotlight (world rect) and strength
uniform float uAntique; uniform vec2 uSeed;      // antique mode strength; per-page seeds (front, back)
in vec3 vPos; in vec3 vN; in vec2 vLocal; in float vCurl;
out vec4 o;
const vec3 PAPER = vec3(0.955, 0.948, 0.932);
uniform sampler2D uPaper;   // rag-paper tile: r fibre relief, g cloudy formation, b foxing, a laid & chain lines
vec2 paperUV(vec2 P, float seed){
  vec2 so = vec2(hash(vec2(seed, 1.7)), hash(vec2(seed, 4.2)));
  vec2 T = P * 1.6 + so * 7.0;
  if (so.x > 0.5) T.x = -T.x;
  return T;
}
// An old book: rag paper gone to ivory and tan, faded iron-gall ink, foxing, tide marks, thumbed corners, browned edges
vec3 ageColor(vec3 c, vec3 cb, vec2 uv, vec2 loc, float seed){
  vec2 P = uv * vec2(1.0, ${PAGE_H.toFixed(4)});
  vec2 so = vec2(hash(vec2(seed, 1.7)), hash(vec2(seed, 4.2))) * 9.0;
  float ag = 0.55 + 0.45 * hash(vec2(seed, 7.3));                 // how much this leaf has suffered
  vec2 T = paperUV(P, seed);
  vec4 pt = texture(uPaper, T);
  float h = pt.r, cloud = pt.g, fox = pt.b;   // laid lines are folded into g
  // the sheet: ivory to tan, uneven, with cloudy formation and laid lines
  float tone = clamp(0.22 * ag + 0.55 * (fbm(P * 1.3 + so) - 0.42) + 0.16 * (cloud - 0.5), 0.0, 1.0);
  vec3 paper = mix(vec3(0.935, 0.865, 0.705), vec3(0.80, 0.655, 0.445), tone);
  paper *= (0.965 + 0.07 * cloud) * (0.975 + 0.045 * h) * 1.0;
  // print: sepia, faded, ink spreading a little into the fibres
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  float lumB = dot(cb, vec3(0.299, 0.587, 0.114));
  lum = min(lum, 1.0 - (1.0 - lumB) * 0.22);
  vec3 cc = mix(c, vec3(lum) * vec3(1.07, 0.96, 0.80), 0.66);
  vec3 ink = vec3(0.17, 0.115, 0.07);
  vec3 r = ink + (paper - ink) * clamp(cc + (1.0 - lum) * 0.10, 0.0, 1.0);  // ink faded, never jet black
  r += (1.0 - lum) * (h - 0.5) * 0.16 * vec3(1.0, 0.9, 0.75);        // ink skipped the high fibres
  // foxing: rust-brown spots, clustered in patches
  float patchy = smoothstep(0.38, 0.68, fbm(P * 2.1 + so * 1.3));
  float f = smoothstep(0.12, 0.85, fox) * (0.25 + 0.75 * patchy) * (0.45 + 0.75 * ag);
  r *= mix(vec3(1.0), vec3(0.78, 0.60, 0.40), clamp(f, 0.0, 1.0) * 0.62);
  // an old water stain with its tide line on some leaves
  if (hash(vec2(seed, 9.1)) > 0.5) {
    vec2 c0 = vec2(hash(vec2(seed, 2.2)) > 0.5 ? 1.0 : 0.0, ${PAGE_H.toFixed(4)} * hash(vec2(seed, 3.4)));
    float d = length((P - c0) * vec2(1.0, 0.8)) + (fbm(P * 3.0 + so) - 0.5) * 0.22;
    float rr = 0.28 + 0.25 * hash(vec2(seed, 5.6));
    float tide = exp(-pow((d - rr) / 0.010, 2.0)) + 0.5 * exp(-pow((d - rr * 0.82) / 0.006, 2.0));
    r *= 1.0 - (tide * 0.16 + smoothstep(rr, rr - 0.08, d) * 0.045) * vec3(0.30, 0.55, 0.90);
  }
  // a cup was set down on a few
  if (hash(vec2(seed, 6.6)) > 0.8) {
    vec2 c0 = vec2(0.2 + 0.6 * hash(vec2(seed, 8.1)), 0.25 + 0.8 * hash(vec2(seed, 8.7)));
    float rr = 0.08 + 0.06 * hash(vec2(seed, 9.9)), d = length(P - c0) + (vnoise(P * 30.0 + so) - 0.5) * 0.006;
    float ring = exp(-pow((d - rr) / 0.0045, 2.0)) * (0.4 + 0.6 * vnoise(P * 40.0 + so));
    r *= 1.0 - (ring * 0.26 + smoothstep(rr, rr - 0.03, d) * 0.05) * vec3(0.25, 0.5, 0.85);
  }
  // thumbed outer corners: grey-brown grime where hands turned the leaf
  vec2 cq = vec2(1.0 - loc.x, min(loc.y + ${(PAGE_H/2).toFixed(4)}, ${(PAGE_H/2).toFixed(4)} - loc.y)) / vec2(0.24, 0.20);
  float smudge = exp(-dot(cq, cq)) * (0.45 + 0.55 * fbm(P * 7.0 + so)) * (0.6 + 0.4 * ag);
  r *= 1.0 - smudge * 0.16 * vec3(0.85, 0.88, 0.95);
  // edges browned by air and hands (outer edges most, spine least), with an irregular tide
  float eo = min(1.0 - loc.x, min(loc.y + ${(PAGE_H/2).toFixed(4)}, ${(PAGE_H/2).toFixed(4)} - loc.y));
  float w = 0.028 + 0.04 * fbm(P * 4.0 + so * 1.7) * (0.6 + 0.6 * ag);
  float burn = 1.0 - smoothstep(0.0, w, eo);
  r *= mix(vec3(1.0), vec3(0.64, 0.48, 0.29), clamp(burn * burn * 0.95, 0.0, 1.0));
  float sp = 1.0 - smoothstep(0.0, 0.05, loc.x);
  r *= mix(vec3(1.0), vec3(0.84, 0.72, 0.54), sp * 0.5);
  return r;
}
vec3 sideTex(bool a, vec2 uv, float bias){ return a ? texture(uTexA, uv, bias).rgb : texture(uTexB, uv, bias).rgb; }
float screenDot(vec2 P, float ang, float cov){        // one halftone separation, anti-aliased, fading to flat tone when dots get tiny
  vec2 c = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * P * 330.0;
  float d = length(fract(c) - 0.5), r = sqrt(clamp(cov, 0.0, 1.0)) * 0.72;
  float aa = length(fwidth(c)) * 0.7;
  float dt = 1.0 - smoothstep(r - aa, r + aa, d);
  return mix(dt, cov, smoothstep(0.22, 0.55, aa));
}
// Read-aloud highlighter, painted into the paper itself: a multiply tint under the ink, so the print stays crisp
uniform vec4 uHl[10]; uniform int uHlN; uniform float uHlA;   // sentence: world rects (min xy, max xy)
uniform vec4 uWord; uniform float uWordA;                      // the word being said
float rbox(vec2 p, vec4 r, float rad){ vec2 c = (r.xy + r.zw) * 0.5, h = (r.zw - r.xy) * 0.5; vec2 q = abs(p - c) - h + rad; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad; }
vec2 hlMask(vec2 p){
  float aa = max(fwidth(p.y), 1e-5) * 1.3;
  float s = 0.0;
  for (int i = 0; i < 10; i++) {
    if (i >= uHlN) break;
    vec4 r = uHl[i]; float hh = r.w - r.y;
    float wob = (vnoise(vec2(p.x * 140.0, float(i) * 7.1)) - 0.5) * hh * 0.16;   // a marker's edge wanders a little
    s = max(s, 1.0 - smoothstep(-aa, aa, rbox(p, r, hh * 0.30) + wob));
  }
  float w = uWordA > 0.001 ? (1.0 - smoothstep(-aa, aa, rbox(p, uWord, (uWord.w - uWord.y) * 0.34))) * uWordA : 0.0;
  return vec2(s * uHlA, w);
}
vec3 highlight(vec3 col, vec2 m){
  col *= mix(vec3(1.0), vec3(1.0, 0.935, 0.70), m.x);
  col *= mix(vec3(1.0), vec3(1.0, 0.80, 0.34), m.y);
  return col;
}
vec3 samplePage(sampler2D t, vec4 has, vec2 uv){
  if (has.x < 0.5) return PAPER;
  return texture(t, uv, -0.45).rgb;
}
void main(){
  vec3 N = normalize(vN);
  vec3 V = uCam - vPos;
  bool front = dot(N, V) > 0.0;
  if (!front) N = -N;
  float u = (uDir > 0.0) ? vLocal.x : 1.0 - vLocal.x;
  float v = clamp(0.5 - vLocal.y / ${PAGE_H.toFixed(6)}, 0.0, 1.0);
  vec2 fuv = front ? vec2(u, v) : vec2(1.0 - u, v);
  vec3 col = (front ? samplePage(uTexA, uHasA, fuv) : samplePage(uTexB, uHasB, fuv)) * WARM;
  vec2 hm = uHlA + uWordA > 0.001 ? hlMask(vPos.xy) : vec2(0.0);
  if (hm.x + hm.y > 0.0) col = highlight(col, hm);
  if (uAntique > 0.001) {
    float seed = front ? uSeed.x : uSeed.y;
    vec2 P = fuv * vec2(1.0, ${PAGE_H.toFixed(4)});
    vec2 so = vec2(hash(vec2(seed, 1.7)), hash(vec2(seed, 4.2))) * 9.0;
    // deckled, worn outer edges with the odd chip
    float eo = min(1.0 - vLocal.x, min(vLocal.y + ${(PAGE_H/2).toFixed(4)}, ${(PAGE_H/2).toFixed(4)} - vLocal.y));
    float along = (1.0 - vLocal.x < min(vLocal.y + ${(PAGE_H/2).toFixed(4)}, ${(PAGE_H/2).toFixed(4)} - vLocal.y)) ? P.y : P.x;
    float chip = smoothstep(0.86, 1.0, vnoise(vec2(along * 18.0, seed))) * 0.010;
    float edgeN = vnoise(vec2(along * 70.0, seed + 3.0)) * 0.003 + vnoise(vec2(along * 32.0, seed + 5.0)) * 0.005 + chip;
    if (eo < edgeN * uAntique) discard;
    vec3 raw = col / WARM;
    vec3 blur = (front ? texture(uTexA, fuv, 2.2).rgb : texture(uTexB, fuv, 2.2).rgb);
    if ((front ? uHasA.x : uHasB.x) < 0.5) blur = raw;
    vec3 aged = ageColor(raw, blur, fuv, vLocal, seed);
    // paper relief catching the light
    vec2 T = paperUV(P, seed); float e = 1.0 / 1024.0;
    float h0 = texture(uPaper, T).r, hx = texture(uPaper, T + vec2(e, 0.0)).r, hy = texture(uPaper, T + vec2(0.0, e)).r;
    aged *= 1.0 + ((hx - h0) * -0.35 + (hy - h0) * 0.55) * 0.55;
    col = mix(col, aged, uAntique);
  }
  if (uMode.z > 0.001) {        // newsprint: cheap pulp, four-colour halftone a hair off register, the other side showing through
    bool sa = front; bool hasThis = (front ? uHasA.x : uHasB.x) > 0.5, hasOther = (front ? uHasB.x : uHasA.x) > 0.5;
    float seed = front ? uSeed.x : uSeed.y;
    vec2 P = fuv * vec2(1.0, ${PAGE_H.toFixed(4)});
    vec4 pt = texture(uPaper, paperUV(P, seed) * 1.8);
    vec3 paper = vec3(0.865, 0.84, 0.765) * (0.95 + 0.09 * pt.g) * (0.965 + 0.06 * pt.r);
    paper *= 1.0 - smoothstep(0.62, 0.95, pt.b) * 0.16 * vec3(0.75, 0.8, 0.9);
    float eo = min(1.0 - vLocal.x, min(vLocal.y + ${(PAGE_H/2).toFixed(4)}, ${(PAGE_H/2).toFixed(4)} - vLocal.y));
    paper *= mix(vec3(1.0), vec3(0.93, 0.86, 0.72), 1.0 - smoothstep(0.0, 0.085, eo + (vnoise(P * 9.0 + seed) - 0.5) * 0.03));
    vec3 r0 = hasThis ? sideTex(sa, fuv, 0.0) : PAPER;
    vec3 rC = hasThis ? sideTex(sa, fuv + vec2(0.0007, -0.0004), 0.0) : PAPER;
    vec3 rM = hasThis ? sideTex(sa, fuv + vec2(-0.0004, 0.0006), 0.0) : PAPER;
    vec3 rb = hasThis ? sideTex(sa, fuv, 1.6) : PAPER;
    r0 = min(r0, mix(vec3(1.0), rb, 0.35));                // ink spreads into the pulp
    float K = 1.0 - max(r0.r, max(r0.g, r0.b));
    float Cc = (1.0 - rC.r - K) / max(1.0 - K, 0.05), Mc = (1.0 - rM.g - K) / max(1.0 - K, 0.05), Yc = (1.0 - r0.b - K) / max(1.0 - K, 0.05);
    float dC = screenDot(P, 0.2618, Cc * 0.72), dM = screenDot(P, 1.309, Mc * 0.70), dY = screenDot(P, 0.0, Yc * 0.65), dK = smoothstep(0.12, 0.80, K + (pt.r - 0.5) * 0.22) * 0.96;   // type and blacks print solid; the pulp roughens their edges
    vec3 n = paper;
    n *= mix(vec3(1.0), vec3(0.34, 0.66, 0.82), dC);
    n *= mix(vec3(1.0), vec3(0.86, 0.38, 0.56), dM);
    n *= mix(vec3(1.0), vec3(0.98, 0.89, 0.24), dY);
    n *= mix(vec3(1.0), vec3(0.21, 0.21, 0.22), dK);
    n += (dK * (pt.r - 0.5)) * 0.10;                       // ink starved on the fibres
    if (hasOther) {                                        // thin paper: the other side reads through, mirrored
      float bl = dot(sideTex(!sa, vec2(1.0 - fuv.x, fuv.y), 1.2), vec3(0.299, 0.587, 0.114));
      n *= 1.0 - (1.0 - bl) * 0.085;
    }
    vec2 cq = vec2(1.0 - vLocal.x, min(vLocal.y + ${(PAGE_H/2).toFixed(4)}, ${(PAGE_H/2).toFixed(4)} - vLocal.y)) / vec2(0.2, 0.17);
    n *= 1.0 - exp(-dot(cq, cq)) * 0.10 * (0.5 + vnoise(P * 6.0 + seed));   // thumbed grey where it was held
    col = mix(col, n, uMode.z);
  }
  float lift = smoothstep(0.0, 0.22, vPos.z);
  col *= mix(gutter(vLocal.x), 1.0, lift);
  vec2 suv = (vPos.xy - uShadowRect.xy) / uShadowRect.zw;
  float sh = texture(uShadow, suv).r * (1.0 - smoothstep(0.002, 0.03, vPos.z));
  col *= 1.0 - sh;
  col = light(col, N, vPos, 0.10 * vCurl);
  if (uMode.x > 0.001) col = mix(col, col * candleLight(vPos, N), uMode.x);
  if (uMode.y > 0.001) col = mix(col, col * sunColor(sunLit(vPos.xy + vec2(0.45, -0.3) * vPos.z)), uMode.y);
  if (uFocusAmt > 0.001) {
    vec2 q = max(max(uFocus.xy - vPos.xy, vPos.xy - uFocus.zw), 0.0);
    float f = smoothstep(0.0, 0.045, length(q)) * uFocusAmt;
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 gal = mix(vec3(lum), col, 0.55) * 0.80 + 0.11;
    vec3 ant = col * vec3(0.60, 0.53, 0.45);          // antique: the rest falls into the lamp's warm shadow, texture intact
    col = mix(col, mix(gal, ant, clamp(uAntique + uMode.x, 0.0, 1.0)), f);
  }
  if (uNight > 0.001) col = mix(col, nightPaper(col), uNight);
  if (uNight > 0.001 && hm.x + hm.y > 0.0) {      // at night the marker glows softly on the dim paper, the ink stays dark
    float paper = smoothstep(0.10, 0.30, dot(col, vec3(0.299, 0.587, 0.114)));
    col += (vec3(0.07, 0.045, 0.0) * hm.x + vec3(0.13, 0.08, 0.0) * hm.y) * paper * uNight;
  }
  o = vec4(col, 1.0);
}`;

// Turning sheet: cylinder curl around an arbitrary fold line
const TURN_VS = `
uniform mat4 uMVP; uniform vec3 uFold; uniform float uR; uniform float uArc; uniform float uDir; uniform float uOffset; uniform vec2 uBias;
in vec2 aPos;               // local page coords, x in [0,1] from spine, y centered
out vec3 vPos; out vec3 vN; out vec2 vLocal; out float vCurl;
const float PI = 3.14159265;
void main(){
  vec2 n = uFold.xy; float d = dot(n, aPos) - uFold.z;
  vec3 p; vec3 N; float curl = 0.0;
  if (d <= 0.0) { p = vec3(aPos, 0.0); N = vec3(0,0,1); }
  else {
    vec2 base = aPos - n * d;
    float A = uArc;
    if (d < A * uR) { float th = d / uR; p = vec3(base + n * uR * sin(th), uR * (1.0 - cos(th))); N = vec3(-n * sin(th), cos(th)); }
    else { float r = d - A * uR; p = vec3(base + n * (uR * sin(A) + r * cos(A)), uR * (1.0 - cos(A)) + r * sin(A)); N = vec3(-n * sin(A), cos(A)); }
    curl = 1.0;
  }
  float flap = smoothstep(0.0, 0.002 + uR, d);
  p.z += mix(uBias.x, uBias.y, flap);
  vec3 w = vec3(p.x * uDir + uOffset, p.y, p.z);
  vN = vec3(N.x * uDir, N.y, N.z);
  vPos = w; vLocal = aPos; vCurl = curl;
  gl_Position = uMVP * vec4(w, 1.0);
}`;

// Static page quad
const STATIC_VS = `
uniform mat4 uMVP; uniform float uDir; uniform float uOffset; uniform float uZ;
in vec2 aPos; out vec3 vPos; out vec3 vN; out vec2 vLocal; out float vCurl;
void main(){
  vec3 w = vec3(aPos.x * uDir + uOffset, aPos.y, uZ);
  vPos = w; vN = vec3(0,0,1); vLocal = aPos; vCurl = 0.0;
  gl_Position = uMVP * vec4(w, 1.0);
}`;

// Shadow map pass: project turning sheet along light onto table
const SHADOW_VS = `
uniform vec3 uFold; uniform float uR; uniform float uArc; uniform float uDir; uniform float uOffset; uniform vec4 uShadowRect;
in vec2 aPos; out float vZ;
const float PI = 3.14159265;
void main(){
  vec2 n = uFold.xy; float d = dot(n, aPos) - uFold.z;
  vec3 p;
  if (d <= 0.0) p = vec3(aPos, 0.0);
  else { vec2 base = aPos - n*d; float A = uArc;
    if (d < A*uR) { float th = d/uR; p = vec3(base + n*uR*sin(th), uR*(1.0-cos(th))); }
    else { float r = d - A*uR; p = vec3(base + n*(uR*sin(A) + r*cos(A)), uR*(1.0-cos(A)) + r*sin(A)); } }
  vec3 w = vec3(p.x*uDir + uOffset, p.y, p.z);
  vec2 s = w.xy + vec2(0.35, -0.55) * w.z * 0.55;   // cast away from light
  vZ = w.z;
  gl_Position = vec4((s - uShadowRect.xy) / uShadowRect.zw * 2.0 - 1.0, 0.0, 1.0);
}`;
const SHADOW_FS = `
in float vZ; out vec4 o;
void main(){
  float a = smoothstep(0.004, 0.05, vZ) * mix(0.62, 0.30, clamp(vZ / 0.5, 0.0, 1.0));
  o = vec4(a, 0, 0, 1);
}`;
const BLUR_VS = `in vec2 aPos; out vec2 vUV; void main(){ vUV = aPos*0.5+0.5; gl_Position = vec4(aPos,0,1); }`;
const BLUR_FS = `
uniform sampler2D uTex; uniform vec2 uStep; in vec2 vUV; out vec4 o;
void main(){
  float w[7] = float[](0.1964825501511404, 0.2969069646728344, 0.09447039785044732, 0.010381362401148057, 0.0,0.0,0.0);
  float s = texture(uTex, vUV).r * w[0];
  for (int i = 1; i < 4; i++) { vec2 off = uStep * (float(i)*1.6 - 0.6); s += (texture(uTex, vUV + off).r + texture(uTex, vUV - off).r) * w[i]; }
  o = vec4(s, 0, 0, 1);
}`;

// Desk shadow under the magazine + page stack edges
const RECT_VS = `uniform mat4 uMVP; uniform vec4 uRect; in vec2 aPos; out vec2 vW;
void main(){ vec2 w = uRect.xy + aPos * uRect.zw; vW = w; gl_Position = uMVP * vec4(w, -0.001, 1.0); }`;
const DROP_FS = `uniform vec4 uBox; uniform float uSoft; uniform float uAlpha; in vec2 vW; out vec4 o;
float sdBox(vec2 p, vec2 b){ vec2 d = abs(p) - b; return length(max(d,0.0)) + min(max(d.x,d.y),0.0); }
void main(){ float d = sdBox(vW - uBox.xy, uBox.zw);
  float a = uAlpha * (1.0 - smoothstep(-uSoft*0.6, uSoft, d)); o = vec4(0,0,0,a); }`;
const STACK_FS = `${GLSL_COMMON}
uniform vec4 uBox; uniform float uSide; uniform float uAntique; in vec2 vW; out vec4 o;
void main(){
  // thin layered page edges: x distance into the stack
  float t = (uSide > 0.0) ? (vW.x - uBox.x) : (uBox.x - vW.x);
  float lines = 0.5 + 0.5 * sin(t / max(uBox.z, 1e-5) * 26.0);
  vec3 c = mix(vec3(0.82,0.80,0.76), vec3(0.95,0.93,0.89), lines);
  float fall = clamp(t / max(uBox.z, 1e-4), 0.0, 1.0);
  c *= 0.97 - 0.16*fall;
  if (uAntique > 0.001) {
    float li = floor(t / max(uBox.z, 1e-5) * 5.0);
    float n = fract(sin(li * 12.9898 + floor(vW.y * 24.0) * 0.731) * 437.585);
    vec3 a = vec3(0.50, 0.37, 0.22) * (0.85 + 0.15 * n) * (0.92 - 0.30 * fall);   // shadowed, aged page block
    c = mix(c, a, uAntique);
    float ragged = fract(sin(floor(vW.y * 160.0) * 7.31 + li) * 91.7);
    if (t > uBox.z * (1.0 - 0.55 * uAntique * ragged)) discard;
  }
  c = mix(c, c * vec3(0.93, 0.90, 0.80), uMode.z);
  c = mix(c, c * candleLight(vec3(vW, 0.0), vec3(0.0, 0.0, 1.0)), uMode.x);
  c = mix(c, c * sunColor(sunLit(vW)), uMode.y);
  if (uNight > 0.001) c = mix(c, nightPaper(c), uNight);
  o = vec4(c, 1.0);
}`;
// Light on the desk itself: the dark room around a candle, the window's shadows on the café table
const DESKLIGHT_FS = `${GLSL_COMMON}
in vec2 vW; out vec4 o;
void main(){
  float lc = dot(candleLight(vec3(vW, 0.0), vec3(0.0, 0.0, 1.0)), vec3(0.4, 0.45, 0.15));
  float ac = clamp(1.0 - lc * 1.1, 0.0, 0.96) * uMode.x;
  float as = (1.0 - sunLit(vW)) * 0.26 * uMode.y;
  float A = 1.0 - (1.0 - ac) * (1.0 - as);
  vec3 C = vec3(0.012, 0.007, 0.003) * ac + vec3(0.03, 0.035, 0.05) * as * (1.0 - ac);
  o = vec4(C, A);
}`;

const progTurn = compile(TURN_VS, PAGE_FS);
const progStatic = compile(STATIC_VS, PAGE_FS);
const progShadow = compile(SHADOW_VS, SHADOW_FS);
const progBlur = compile(BLUR_VS, BLUR_FS);
const progDrop = compile(RECT_VS, DROP_FS);
const progStack = compile(RECT_VS, STACK_FS);
const DESKSH_FS = `uniform sampler2D uShadow; uniform vec4 uShadowRect; in vec2 vW; out vec4 o;
void main(){ float a = texture(uShadow, (vW - uShadowRect.xy) / uShadowRect.zw).r; o = vec4(0,0,0,a*0.55); }`;
const progDeskSh = compile(RECT_VS, DESKSH_FS);
const progDeskLight = compile(RECT_VS, DESKLIGHT_FS);

// Geometry
function gridMesh(nx, ny) {
  const v = [], idx = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v.push(i / nx * PAGE_W, (j / ny - 0.5) * PAGE_H);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    idx.push(a, b, d, a, d, c);
  }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: idx.length };
}
for (const pr of [progTurn, progStatic, progShadow, progBlur, progDrop, progStack, progDeskSh, progDeskLight]) gl.bindAttribLocation(pr.p, 0, 'aPos');
const meshTurn = gridMesh(56, 72);
const meshQuad = gridMesh(1, 1);
const unitQuad = (() => {
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null); return vao;
})();
const clipQuad = (() => {
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null); return vao;
})();

// Shadow framebuffers
const SH_RECT = [-2.1, -1.15, 4.2, 2.3];
const SH_W = 640, SH_H = 352;
function makeTarget(w, h) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { t, f };
}
const shA = makeTarget(SH_W, SH_H), shB = makeTarget(SH_W, SH_H);
const blankTex = (() => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255])); return t; })();

// Antique paper tile (tileable, repeats with a per-leaf offset); a flat grey stand-in until it loads
const paperTex = (() => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 0, 255]));
  const img = new Image(); img.decoding = 'async';
  img.onload = () => { gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    dirty = true; };
  img.src = 'antique/paper.webp'; return t; })();

// ---------- Textures ----------
// level: 0 none, 1 thumb, 2 flip, 3 zoom
const tex = Array.from({ length: N_PAGES + 1 }, () => ({ t: null, level: 0, loading: 0, used: 0 }));
function upload(page, src, level) {
  const e = tex[page];
  if (e.level > level) return;
  const t = e.t || gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
  e.t = t; e.level = level; dirty = true;
}
let thumbsImg = null;
function loadThumbs() {
  return new Promise(res => {
    const img = new Image(); img.decoding = 'async';
    img.onload = () => { thumbsImg = img;
      const c = document.createElement('canvas'); c.width = TH.w; c.height = TH.h; const cx = c.getContext('2d');
      for (let p = 1; p <= N_PAGES; p++) { const i = p - 1; cx.clearRect(0, 0, TH.w, TH.h); cx.fillStyle = '#f3f1ec'; cx.fillRect(0, 0, TH.w, TH.h); if (!MAG.blank || p !== N_PAGES) cx.drawImage(img, (i % TH.cols) * TH.w, Math.floor(i / TH.cols) * TH.h, TH.w, TH.h, 0, 0, TH.w, TH.h); upload(p, c, 1); }
      res();
    };
    img.onerror = res; img.src = TH.url;
  });
}
const pad3 = n => String(n).padStart(3, '0');
let inflight = 0; const MAX_INFLIGHT = 4;
function wantLevel(page) {
  // pages near the current/target spread get flip resolution; visible pages get zoom res when zoomed
  const k = focusSpread();
  const s = spreadOfPage(page);
  const dist = Math.abs(s - k);
  if (dist === 0 && view.zoomTarget > 1.2) return { level: 3, pri: 0 };
  if (dist <= 3) return { level: 2, pri: dist + 1 };
  return { level: 1, pri: 99 };
}
function pumpLoads() {
  if (inflight >= MAX_INFLIGHT) return;
  const cand = [];
  for (let p = 1; p <= N_PAGES; p++) {
    const w = wantLevel(p), e = tex[p];
    if (e.fail >= 4 || (e.retryAt && performance.now() < e.retryAt)) continue;
    if (w.level > e.level && e.loading < w.level) cand.push([w.pri, p, w.level]);
  }
  cand.sort((a, b) => a[0] - b[0]);
  for (const [, p, lvl] of cand) {
    if (inflight >= MAX_INFLIGHT) break;
    loadPage(p, lvl);
  }
}
async function loadPage(p, lvl) {
  const e = tex[p]; e.loading = lvl; inflight++;
  try {
    const bmp = await MAG.load(lvl, p);
    upload(p, bmp, lvl); bmp.close && bmp.close();
    if (lvl === 2) loadedFlip++;
  } catch (err) { e.loading = 0; e.fail = (e.fail || 0) + 1; e.retryAt = performance.now() + 1500 * e.fail; setTimeout(pumpLoads, 1600 * e.fail); }
  inflight--; pumpLoads();
}
let loadedFlip = 0;
// Evict zoom textures far from view to keep memory sane
function evict() {
  const k = focusSpread();
  for (let p = 1; p <= N_PAGES; p++) {
    const e = tex[p];
    if (e.level === 3 && Math.abs(spreadOfPage(p) - k) > 1) { e.level = 1; e.loading = 0;
      // downgrade back to thumbnail quickly; flip res will be reloaded by pump if needed
      const i = p - 1, c = document.createElement('canvas'); c.width = TH.w; c.height = TH.h;
      if (thumbsImg) { c.getContext('2d').drawImage(thumbsImg, (i % TH.cols) * TH.w, Math.floor(i / TH.cols) * TH.h, TH.w, TH.h, 0, 0, TH.w, TH.h); upload(p, c, 1); } }
  }
}

// ---------- Book state ----------
// side[s]: 0 = sheet lies on the right, 1 = on the left. Turning sheets are in `turns`.
const side = new Uint8Array(N_SHEETS);
const turns = [];  // active turning sheets
let dirty = true;
// read-aloud highlight (world rects), drawn by the page shader
const hl = { on: false, bands: [], word: null, a: 0, wa: 0 }, hlBuf = new Float32Array(40);
function setHighlightUniforms(prog, on) {
  const u = prog.u;
  if (!on) { gl.uniform1f(u.uHlA, 0); gl.uniform1f(u.uWordA, 0); gl.uniform1i(u.uHlN, 0); return; }
  const n = Math.min(10, hl.bands.length);
  for (let i = 0; i < n; i++) hlBuf.set(hl.bands[i], i * 4);
  if (n) gl.uniform4fv(u.uHl, hlBuf);
  gl.uniform1i(u.uHlN, n); gl.uniform1f(u.uHlA, hl.a);
  if (hl.word) gl.uniform4f(u.uWord, ...hl.word);
  gl.uniform1f(u.uWordA, hl.word ? hl.wa : 0);
}

function settledSpread() { let k = 0; while (k < N_SHEETS && side[k] === 1) k++; return k; }
function targetSpread() {
  let k = settledSpread();
  for (const t of turns) { if (t.target === 'complete') k += t.dir; }
  return Math.max(0, Math.min(LAST, k));
}
function focusSpread() { return goal != null ? goal : targetSpread(); }
let goal = null;

function isTurning(s) { return turns.some(t => t.sheet === s); }
function staticPages() {
  let L = -1, R = N_SHEETS;
  for (let s = 0; s < N_SHEETS; s++) if (side[s] === 1 && !isTurning(s)) L = s;
  for (let s = N_SHEETS - 1; s >= 0; s--) if (side[s] === 0 && !isTurning(s)) R = s;
  return { left: L >= 0 ? sheetBack(L) : 0, right: R < N_SHEETS ? sheetFront(R) : 0 };
}
// how far each sheet is turned (0 right .. 1 left)
function sheetAngle(s) {
  const t = turns.find(t => t.sheet === s);
  if (!t) return side[s];
  return t.dir > 0 ? t.progress : 1 - t.progress;
}

// ---------- Turn physics ----------
// Local "forward" frame: spine at x=0, the lifting page spans x in [0,1].
const H2 = PAGE_H / 2;
function makeTurn(sheet, dir, P0, mode) {
  const t = { sheet, dir, P0: { x: P0.x, y: P0.y }, P: { x: P0.x, y: P0.y }, V: { x: 0, y: 0 }, mode, target: 'follow',
    progress: 0, R: 0, arc: Math.PI, liftA: 0, fold: [1, 0, 2], aim: { x: P0.x, y: P0.y }, t: 0, dur: 0.7, lift: 0, done: false, stiff: 1 };
  turns.push(t); dirty = true;
  return t;
}
function constrain(t, P) {
  const S1 = { x: 0, y: H2 }, S2 = { x: 0, y: -H2 };
  const r1 = Math.hypot(t.P0.x - S1.x, t.P0.y - S1.y), r2 = Math.hypot(t.P0.x - S2.x, t.P0.y - S2.y);
  for (let i = 0; i < 4; i++) {
    for (const [S, r] of [[S1, r1], [S2, r2]]) {
      const dx = P.x - S.x, dy = P.y - S.y, d = Math.hypot(dx, dy);
      if (d > r) { P.x = S.x + dx * r / d; P.y = S.y + dy * r / d; }
    }
  }
  return P;
}
function computeFold(t) {
  const P0 = t.P0, P = t.P;
  const dx = P0.x - P.x, dy = P0.y - P.y, len = Math.hypot(dx, dy);
  if (len < 1e-4) { t.fold = [1, 0, 5]; t.R = 0.001; t.progress = 0; return; }
  const n = [dx / len, dy / len];
  const mx = (P0.x + P.x) / 2, my = (P0.y + P.y) / 2;
  const p = Math.max(0, Math.min(1, (P0.x - P.x) / (2 * P0.x)));
  t.progress = p;
  const base = t.sheet === 0 || t.sheet === N_SHEETS - 1 ? 0.03 : 0.012;
  let R = base + 0.16 * Math.pow(Math.sin(Math.PI * Math.min(p, 1)), 0.75);
  R = Math.min(R, len * 0.32);
  R = Math.max(R, 0.004);
  let c = n[0] * mx + n[1] * my - Math.PI * R * 0.5;
  // never lift the spine
  const dTop = n[0] * 0 + n[1] * H2 - c, dBot = n[0] * 0 - n[1] * H2 - c;
  const m = Math.max(dTop, dBot);
  if (m > 0) c += m;
  t.fold = [n[0], n[1], c]; t.R = R;
  // the free part of the page rises off the paper mid-turn instead of sliding flat
  t.arc = Math.PI - t.liftA * Math.pow(Math.sin(Math.PI * p), 1.5);
}
const ease = x => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
function stepTurn(t, dt) {
  const target = { x: t.P0.x, y: t.P0.y };
  const T = { x: -t.P0.x, y: t.P0.y };   // mirror across spine: fully turned
  if (t.mode === 'anim') {
    t.t += dt / t.dur;
    const e = ease(Math.min(1, t.t));
    const x = t.P0.x + (T.x - t.P0.x) * e;
    const y = t.P0.y + t.lift * Math.sin(Math.PI * Math.min(1, t.t)) * (1 - 0.3 * e);
    t.P.x = x; t.P.y = y; constrain(t, t.P);
    if (t.t >= 1) { t.P.x = T.x; t.P.y = T.y; t.done = true; }
  } else {
    let aim;
    if (t.mode === 'drag' || t.mode === 'peek' || t.mode === 'swipe') aim = t.aim;
    else if (t.target === 'complete') aim = T;
    else aim = target;
    // critically damped spring toward aim
    const k = t.mode === 'drag' ? 900 : t.mode === 'peek' ? 260 : 210 * t.stiff, c = 2 * Math.sqrt(k);
    // small fixed steps: one big step of a stiff spring overshoots and blows up when frames are slow
    // (below ~30 fps: battery saver, Low Power Mode, busy machine), so a dragged page would snap back or stick
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
    for (let i = 0; i < n; i++) {
      const ax = k * (aim.x - t.P.x) - c * t.V.x, ay = k * (aim.y - t.P.y) - c * t.V.y;
      t.V.x += ax * h; t.V.y += ay * h;
      t.P.x += t.V.x * h; t.P.y += t.V.y * h;
      constrain(t, t.P);
    }
    if (t.mode === 'release') {
      const dist = Math.hypot(aim.x - t.P.x, aim.y - t.P.y), sp = Math.hypot(t.V.x, t.V.y);
      if (t.target === 'complete' && (t.P.x <= T.x + 0.004 || (dist < 0.004 && sp < 0.05))) { t.P.x = T.x; t.P.y = T.y; t.done = true; }
      if (t.target === 'cancel' && dist < 0.003 && sp < 0.05) { t.P.x = t.P0.x; t.P.y = t.P0.y; t.done = true; t.cancelled = true; }
    }
    if (t.mode === 'peek' && t.peekOut && Math.hypot(t.P.x - t.P0.x, t.P.y - t.P0.y) < 0.003) { t.done = true; t.cancelled = true; }
  }
  const liftGoal = t.mode === 'drag' || t.mode === 'peek' ? 0.32 : t.mode === 'swipe' ? 0.55 : 0.8;
  t.liftA += (liftGoal - t.liftA) * (1 - Math.exp(-dt * 6));
  computeFold(t);
  if (t.done) {
    if (!t.cancelled) side[t.sheet] = t.dir > 0 ? 1 : 0;
    turns.splice(turns.indexOf(t), 1);
    afterSettle();
  }
}

// Starting turns
// a sheet that is only peeking (corner lifted on hover) still counts as available
const busy = s => turns.some(t => t.sheet === s && t.mode !== 'peek');
function nextSheetForward() {
  for (let s = 0; s < N_SHEETS; s++) if (side[s] === 0 && !busy(s)) return s;
  return -1;
}
function nextSheetBackward() {
  for (let s = N_SHEETS - 1; s >= 0; s--) if (side[s] === 1 && !busy(s)) return s;
  return -1;
}
function dropPeeks(except) { for (const t of [...turns]) if (t.mode === 'peek' && t !== except) turns.splice(turns.indexOf(t), 1); }
function flip(dir, opts = {}) {
  // reverse an in-flight turn in the opposite direction first
  const opp = turns.filter(t => t.dir === -dir && t.target === 'complete' && t.mode !== 'drag');
  if (opp.length) {
    const t = opp[opp.length - 1];
    t.mode = 'release'; t.target = 'cancel'; t.stiff = 1.3; playFlip(0.6); return true;
  }
  if (turns.filter(t => t.mode === 'anim').length >= 5) return false;
  const s = dir > 0 ? nextSheetForward() : nextSheetBackward();
  if (s < 0) return false;
  // a peek on this sheet turns into the real flip
  const pk = turns.find(t => t.sheet === s && t.mode === 'peek' && t.dir === dir);
  dropPeeks(pk);
  if (pk) { pk.mode = 'release'; pk.target = 'complete'; pk.stiff = 1.25; playFlip(); updateUI(); return true; }
  const y0 = opts.y != null ? opts.y : -H2 * 0.62;
  const t = makeTurn(s, dir, { x: 1.0, y: y0 }, 'anim');
  t.target = 'complete';
  t.dur = opts.dur || 0.42;
  t.lift = opts.lift != null ? opts.lift : H2 * 0.55;
  playFlip(); updateUI();
  return true;
}

// Jumps riffle through a few sheets
function goTo(spread) {
  spread = Math.max(0, Math.min(LAST, spread));
  const cur = targetSpread();
  if (spread === cur) return;
  const dir = spread > cur ? 1 : -1;
  const n = Math.abs(spread - cur);
  if (n <= 2) { for (let i = 0; i < n; i++) later(() => flip(dir, { dur: 0.42 }), i * 110); return; }
  // finish/cancel nothing fancy: settle active turns immediately
  for (const t of [...turns]) { if (t.target === 'complete' || t.mode === 'anim') side[t.sheet] = t.dir > 0 ? 1 : 0; }
  turns.length = 0;
  const k0 = settledSpread();
  const riffle = Math.min(6, Math.abs(spread - k0));
  goal = spread; pumpLoads();
  // choose evenly spaced sheets to animate; instantly move the rest
  const sheets = [];
  for (let i = 0; i < riffle; i++) {
    const f = riffle === 1 ? 1 : i / (riffle - 1);
    sheets.push(dir > 0 ? Math.round(k0 + f * (spread - 1 - k0)) : Math.round(k0 - 1 + f * (spread - (k0 - 1))));
  }
  let prev = dir > 0 ? k0 - 1 : k0;
  sheets.forEach((s, i) => {
    later(() => {
      if (dir > 0) { for (let q = prev + 1; q < s; q++) side[q] = 1; }
      else { for (let q = prev - 1; q > s; q--) side[q] = 0; }
      prev = s;
      const t = makeTurn(s, dir, { x: 1, y: -H2 * (0.45 + 0.1 * Math.sin(i * 1.7)) }, 'anim');
      t.target = 'complete'; t.dur = i === sheets.length - 1 ? 0.5 : 0.36; t.lift = H2 * 0.5;
      if (i === sheets.length - 1) t.onDone = () => { goal = null; };
      playFlip(0.5);
    }, i * 85);
  });
  later(() => { goal = null; }, sheets.length * 85 + 800);
  updateUI();
}

function afterSettle() { updateUI(); pumpLoads(); saveSpot(); if (!pointer.down) hoverUpdate(pointer.x, pointer.y); }

// ---------- View / camera ----------
const view = { vw: 1, vh: 1, dpr: 1, s: 1, D: 4, cy: 0, f: 1, aspect: 1, zoom: 1, zoomTarget: 1, tx: 0, ty: 0, txT: 0, tyT: 0, offset: 0, offsetV: 0, mvp: new Float32Array(16) };
const FOV = 30 * Math.PI / 180;
const MARGIN = { top: 52, bottom: 132, side: 56 };
// Full-height view (V): the pages fill the screen with only a thin margin (no masthead, no thumbnail strip). The
// usual floating toolbar stays at the bottom, over the pages, and tucks itself away; it comes back when the mouse
// nears the bottom of the screen or a finger taps the bottom edge, and tucks away again when left alone.
const fv = { on: false, fs: false };
try { fv.on = localStorage.getItem('mag.fullview') === '1'; } catch (e) {}
function layoutFullView() {
  const b = document.body;
  if (!fv.on) { b.classList.remove('fv', 'chrome'); UI.bottom = 78; return false; }
  const pad = innerHeight < 560 ? 6 : 10;
  b.classList.add('fv');
  MARGIN.top = pad; MARGIN.bottom = pad; MARGIN.side = pad;
  UI.bottom = 24;   // guided reading can use the bottom of the screen too
  return true;
}
// the toolbar in full-height view
let chromeT = 0, overBar = false, kbNav = false;
addEventListener('keydown', e => { if (e.key === 'Tab') kbNav = true; }, true);
addEventListener('pointerdown', () => { kbNav = false; }, true);
function chromeBusy() {
  const lm = $('lookMenu'), lv = $('laVoices'), ae = document.activeElement;
  // a keyboard user tabbing through the toolbar keeps it out until focus leaves it (a button that merely
  // kept focus after a click or a tap doesn't count)
  const kb = kbNav && ae && ae !== document.body && $('bottom').contains(ae);
  return (lm && !lm.hidden) || (lv && !lv.hidden) || document.body.classList.contains('listening') || anyPanel() || overBar || kb;
}
function showChrome(ms = 3000) {
  if (!fv.on) return;
  document.body.classList.add('chrome');
  clearTimeout(chromeT); chromeT = setTimeout(hideChrome, ms);
}
function hideChrome(force) {
  clearTimeout(chromeT);
  if (!fv.on) return;
  const listening = document.body.classList.contains('listening');
  if ((!force || listening) && chromeBusy()) { chromeT = setTimeout(hideChrome, 1500); return; }
  $('lookMenu').hidden = true; $('bLook').setAttribute('aria-expanded', 'false');
  document.body.classList.remove('chrome');
}
const chromeZone = () => Math.max(72, Math.min(130, innerHeight * 0.12));   // the strip of screen the toolbar lives in
addEventListener('pointermove', e => {
  if (!fv.on || e.pointerType === 'touch') return;
  if (e.clientY > innerHeight - chromeZone()) showChrome();
}, { passive: true });
{ const bot = $('bottom');
  bot.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') overBar = true; });
  bot.addEventListener('pointerleave', () => { overBar = false; });
  // a finger using the toolbar keeps it out a while longer
  bot.addEventListener('pointerdown', () => { if (fv.on) showChrome(4000); }); }
// the voice's player lives in the toolbar: it comes out when Listen starts, and tucks away after it stops
{ let was = false; new MutationObserver(() => { const on = document.body.classList.contains('listening'); if (on !== was) { was = on; if (fv.on) showChrome(on ? 3000 : 1800); } }).observe(document.body, { attributes: true, attributeFilter: ['class'] }); }
addEventListener('focusin', e => { if (fv.on && e.target.closest && e.target.closest('#bottom')) showChrome(); });
addEventListener('focusout', e => { if (fv.on && kbNav && !(e.relatedTarget && $('bottom').contains(e.relatedTarget))) showChrome(1200); });
function setFullView(on, fromKey) {
  fv.on = !!on;
  try { localStorage.setItem('mag.fullview', fv.on ? '1' : '0'); } catch (e) {}
  $('bView').setAttribute('aria-pressed', String(fv.on));
  $('lookMenu').hidden = true;
  // full height means the browser's own bars go too, where the browser allows it (not on iPhone)
  try {
    const fsOn = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (fv.on && !fsOn) { const el = document.documentElement, rq = el.requestFullscreen || el.webkitRequestFullscreen;
      if (rq) { const r = rq.call(el); fv.fs = true; if (r && r.catch) r.catch(() => { fv.fs = false; }); } }
    else if (!fv.on && fsOn && fv.fs) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
    if (!fv.on) fv.fs = false;
  } catch (e) { fv.fs = false; }
  MARGIN.side = 56;
  resize();
  if (fv.on) showChrome(2200); else document.body.classList.remove('chrome');
  if (guide.on) { guide.stops = stopsForSpread(guide.spread); applyStop(guide.stops[Math.min(guide.idx, guide.stops.length - 1)], 0.01); }
  else setZoom(1, null, null, true);
  updateUI();
}
function measureChrome() {
  if (layoutFullView()) return;
  MARGIN.side = 56;
  // the book fits between the masthead and the thumbnail strip, whatever their real size is
  const top = document.querySelector('#top .mast') || document.getElementById('top'), bottom = document.getElementById('bottom');
  if (top) { const r = top.getBoundingClientRect(); MARGIN.top = Math.max(36, Math.round(r.bottom + 16)); }
  if (bottom && !document.body.classList.contains('reading')) {
    const r = bottom.getBoundingClientRect(); if (r.height > 20) MARGIN.bottom = Math.max(96, Math.round(innerHeight - r.top + 16));
  }
}
function resize() {
  measureChrome();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  view.vw = innerWidth; view.vh = innerHeight; view.dpr = dpr;
  canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr);
  const availW = view.vw - MARGIN.side * 2, availH = view.vh - MARGIN.top - MARGIN.bottom;
  view.s = Math.min(availW / (2 * PAGE_W), availH / PAGE_H);
  view.f = 1 / Math.tan(FOV / 2);
  view.D = (view.vh / 2) / view.s * view.f;
  const centerPx = MARGIN.top + availH / 2;
  view.cy = (centerPx - view.vh / 2) / view.s;
  view.aspect = view.vw / view.vh;
  dirty = true;
}
function computeMVP() {
  const { f, aspect, D, cy, zoom, tx, ty } = view;
  const near = D * 0.4, far = D * 1.6;
  // P * V (camera at (0,cy,D) looking down -z) then screen zoom/pan
  const A = (far + near) / (near - far), B = 2 * far * near / (near - far);
  const m = view.mvp;
  // clip = P * (world - cam)
  // x_c = f/aspect * x ; y_c = f*(y - cy) ; z_c = A*(z - D) + B ; w = -(z - D)
  // apply S: x' = zoom*x_c + tx*w ; y' = zoom*y_c + ty*w
  m.fill(0);
  m[0] = zoom * f / aspect; m[8] = -tx; m[12] = tx * D;
  m[5] = zoom * f; m[9] = -ty; m[13] = -zoom * f * cy + ty * D;
  m[10] = A; m[14] = -A * D + B;
  m[11] = -1; m[15] = D;
  // column-major: m[col*4+row]
  // x' = m0*x + m4*y + m8*z + m12 ; w = m3 x + m7 y + m11 z + m15
}
function screenToWorld(px, py) {
  const nx = (px / view.vw) * 2 - 1, ny = 1 - (py / view.vh) * 2;
  const x1 = (nx - view.tx) / view.zoom, y1 = (ny - view.ty) / view.zoom;
  return { x: x1 * view.D * view.aspect / view.f, y: y1 * view.D / view.f + view.cy };
}
function worldToScreen(x, y) {
  const nx = (x * view.f / view.aspect / view.D) * view.zoom + view.tx;
  const ny = ((y - view.cy) * view.f / view.D) * view.zoom + view.ty;
  return { x: (nx + 1) / 2 * view.vw, y: (1 - ny) / 2 * view.vh };
}
function bookOffsetTarget() {
  const k = targetSpread();
  return k === 0 ? -0.5 : k === LAST ? 0.5 : 0;
}
function clampPan(z, tx, ty) {
  // keep the spread in view when zoomed
  const k = focusSpread();
  const x0 = (k === 0 ? 0 : -1) + view.offset, x1 = (k === LAST ? 0 : 1) + view.offset;
  const a = worldToNdcRaw(x0, -H2), b = worldToNdcRaw(x1, H2);
  const lim = (lo, hi, t, m) => {
    const L = lo * z + t, Hh = hi * z + t;
    if ((hi - lo) * z <= 2 - 2 * m) return (lo + hi) / 2 * (1 - z);   // fits: keep it where the layout put it (clear of the toolbar)
    if (L > -1 + m) return -1 + m - lo * z;
    if (Hh < 1 - m) return 1 - m - hi * z;
    return t;
  };
  return [lim(a.x, b.x, tx, 0.03), lim(a.y, b.y, ty, 0.04)];
}
function worldToNdcRaw(x, y) { return { x: x * view.f / view.aspect / view.D, y: (y - view.cy) * view.f / view.D }; }
function setZoom(z, px, py, instant) {
  z = Math.max(1, Math.min(5, z));
  if (view.tween) { view.tween = null; view.zoomTarget = view.zoom; view.txT = view.tx; view.tyT = view.ty; }
  if (z <= 1.001 && guide.on) { guide.on = false; document.body.classList.remove('reading'); spot.goalAmt = 0; updateReadUI(null); }
  if (px == null) { px = view.vw / 2; py = view.vh / 2; }
  const nx = (px / view.vw) * 2 - 1, ny = 1 - (py / view.vh) * 2;
  // keep the world point under the cursor fixed (relative to the target state)
  const x0 = (nx - view.txT) / view.zoomTarget, y0 = (ny - view.tyT) / view.zoomTarget;
  let tx = nx - z * x0, ty = ny - z * y0;
  [tx, ty] = clampPan(z, tx, ty);
  view.zoomTarget = z; view.txT = tx; view.tyT = ty;
  if (instant) { view.zoom = z; view.tx = tx; view.ty = ty; }
  if (z > 1.2) for (const t of [...turns]) if (t.mode === 'peek') { t.peekOut = true; t.aim = { ...t.P0 }; }
  pumpLoads(); updateZoomUI(); dirty = true;
}
function panBy(dxPx, dyPx) {
  if (view.zoomTarget <= 1.001) return;
  if (view.tween) { view.tween = null; view.zoomTarget = view.zoom; view.txT = view.tx; view.tyT = view.ty; }
  let tx = view.txT + dxPx / view.vw * 2, ty = view.tyT - dyPx / view.vh * 2;
  [tx, ty] = clampPan(view.zoomTarget, tx, ty);
  view.txT = tx; view.tyT = ty; view.tx = tx; view.ty = ty; dirty = true;
}

function panTo(tx, ty) { [tx, ty] = clampPan(view.zoomTarget, tx, ty); view.txT = tx; view.tyT = ty; view.panV = null; dirty = true; }
// put world point (x, y) at screen position (sx, sy) at the current target zoom
function focusWorld(x, y, sx, sy) {
  const r = worldToNdcRaw(x, y), z = view.zoomTarget;
  panTo((sx / view.vw * 2 - 1) - z * r.x, (1 - sy / view.vh * 2) - z * r.y);
}
function viewWorldRect() {
  const a = screenToWorldAt(0, 0), b = screenToWorldAt(view.vw, view.vh);
  return { x0: a.x, x1: b.x, top: a.y, bottom: b.y };
}
function screenToWorldAt(px, py) { // using target (not animated) zoom/pan
  const nx = (px / view.vw) * 2 - 1, ny = 1 - (py / view.vh) * 2;
  const x1 = (nx - view.txT) / view.zoomTarget, y1 = (ny - view.tyT) / view.zoomTarget;
  return { x: x1 * view.D * view.aspect / view.f, y: y1 * view.D / view.f + view.cy };
}
const pageFitZoom = () => Math.min(4, Math.max(1.6, (view.vw - 48) / view.s));
// papers: a comfortable reading size (about 16 px text) rather than filling the screen edge to edge
const viewZoom = () => KIND === 'paper' ? Math.min(pageFitZoom(), Math.max(1.2, 1.6 * (MAG.wpt || 585) / view.s)) : pageFitZoom();
// Space-bar reading: scroll down the page, then over to the right page, then turn
function readOn(dir) {
  if (view.zoomTarget <= 1.01) { flip(dir); return; }
  const r = viewWorldRect(), vhW = r.top - r.bottom, eps = 0.01;
  const cx = (r.x0 + r.x1) / 2 - view.offset;
  const k = focusSpread();
  const topY = 48, sxMid = view.vw / 2;
  if (dir > 0) {
    if (r.bottom > -H2 + eps) { panTo(view.txT, view.tyT + Math.min(0.85 * vhW, r.bottom + H2 + 0.02) * view.f / view.D * view.zoomTarget); return; }
    if (cx < 0 && k < LAST) { focusWorld(view.offset + 0.5, H2, sxMid, topY); return; }
    if (flip(1)) later(() => focusWorld(view.offset - 0.5, H2, sxMid, topY), 30);
  } else {
    if (r.top < H2 - eps) { panTo(view.txT, view.tyT - Math.min(0.85 * vhW, H2 - r.top + 0.02) * view.f / view.D * view.zoomTarget); return; }
    if (cx > 0 && k > 0) { focusWorld(view.offset - 0.5, -H2, sxMid, view.vh - topY); return; }
    if (flip(-1)) later(() => focusWorld(view.offset + 0.5, -H2, sxMid, view.vh - topY), 30);
  }
}
// ---------- Guided reading: the camera reads the article with you, column by column ----------
// ---------- Reading looks (modes) ----------
const LOOKS = ['gallery', 'antique', 'candle', 'sun', 'news'];
const LOOK_NAMES = { gallery: 'Gallery', antique: 'Antique', candle: 'Candlelight', sun: 'Sunday', news: 'Newsprint' };
const look = { name: 'gallery', w: { antique: 0, candle: 0, sun: 0, news: 0 } };
try { const v = localStorage.getItem('mag.look'); if (LOOKS.includes(v)) look.name = v; } catch (e) {}
for (const k in look.w) look.w[k] = look.name === k ? 1 : 0;
const flick = [1, 0, 0];
// Night reading (the simple Gallery look only): a dim warm page on a dark desk
const night = { on: false, w: 0 };
try { night.on = localStorage.getItem('mag.night') === '1'; } catch (e) {}
const nightGoal = () => night.on && look.name === 'gallery' ? 1 : 0;
night.w = nightGoal();
function applyNightUI() { const g = nightGoal(); document.body.classList.toggle('night', !!g); const b = $('bNight'); if (b) { b.setAttribute('aria-pressed', String(night.on)); b.hidden = look.name !== 'gallery'; } }
function setNight(on) { night.on = on; try { localStorage.setItem('mag.night', on ? '1' : '0'); } catch (e) {} applyNightUI(); dirty = true; wake(); }
const deskCandle = $('deskCandle');
function lookMoving() { for (const k in look.w) if (look.w[k] !== (look.name === k ? 1 : 0)) return true; return false; }
function setLook(name) {
  if (!LOOKS.includes(name)) return;
  look.name = name;
  try { localStorage.setItem('mag.look', name); } catch (e) {}
  document.body.dataset.look = name;
  document.querySelectorAll('#lookMenu [data-look]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.look === name)));
  $('bLook').querySelector('span').textContent = LOOK_NAMES[name];
  applyNightUI();
  dirty = true;
}
let REGIONS = {};
const prefs = { guided: true };
try { prefs.guided = localStorage.getItem('mag.guided') !== '0'; } catch (e) {}
function setGuided(on) {
  prefs.guided = on; try { localStorage.setItem('mag.guided', on ? '1' : '0'); } catch (e) {}
  $('bRead').setAttribute('aria-pressed', String(on));
  $('bRead').title = on ? 'Guided reading is on: Space and double-click follow the columns (R)' : 'Guided reading is off: double-click zooms, Space scrolls (R)';
  if (on) { if (view.zoomTarget > 1.01 || !guide.on) guideStep(1); }
  else if (guide.on) {   // stay where you are, just stop guiding
    guide.on = false; document.body.classList.remove('reading'); spot.goalAmt = 0; updateReadUI(null);
    view.tween = null; view.zoomTarget = view.zoom; view.txT = view.tx; view.tyT = view.ty; updateZoomUI();
  }
}
Promise.resolve(MAG.regions()).then(j => { REGIONS = j || {}; }).catch(() => {});
const spot = { rect: [0, 0, 0, 0], amt: 0, goalRect: [0, 0, 0, 0], goalAmt: 0 };
const guide = { on: false, stops: [], idx: 0, spread: -1 };
const READ_PX_PER_PT = 1.8;                     // ~17px body text
const UI = { top: 58, bottom: 78 };
// page (pdf) -> world rect of a normalized region on the given side of the spine
function pageRectWorld(side, r) {
  const x0 = side < 0 ? -1 + r[0] : r[0], x1 = side < 0 ? -1 + r[2] : r[2];
  return { x0: x0 + view.offset, x1: x1 + view.offset, y0: H2 - r[1] * PAGE_H, y1: H2 - r[3] * PAGE_H };   // y0 top, y1 bottom
}
function readZoom() { return READ_PX_PER_PT * (MAG.wpt || 585) / view.s; }
function camFor(z, wx, wy, sx, sy) {   // zoom/pan that puts world (wx,wy) at screen (sx,sy)
  const r = worldToNdcRaw(wx, wy);
  return { z, tx: (sx / view.vw * 2 - 1) - z * r.x, ty: (1 - sy / view.vh * 2) - z * r.y };
}
// ---------- pictures on a page: photos, drawings, charts ----------
// Found from the page image itself: textured or drawn areas that are not text. Each one becomes a stop, so
// guided reading and read-aloud pause on it instead of skipping it. Captions are the small lines next to it.
const FIGS = {};
function figsReady(p) { return FIGS[p] && FIGS[p].v; }
function figsFor(p) {
  if (!p || p > N_PAGES) return Promise.resolve([]);
  if (!FIGS[p]) {
    const f = FIGS[p] = { v: null };
    f.p = detectFigs(p).catch(() => []).then(v => {
      f.v = v;
      // guided reading already on this spread: add the pictures to its stops, staying on the same stop
      if (v.length && guide.on && pagesOfSpread(guide.spread).includes(p)) {
        const cur = guide.stops[guide.idx], ns = stopsForSpread(guide.spread);
        const same = ns.findIndex(st => st.kind === cur.kind && st.side === cur.side && st.ri === cur.ri && st.part === cur.part && st.r === cur.r);
        guide.stops = ns; if (same >= 0) guide.idx = same;
      }
      return v;
    });
  }
  return FIGS[p].p;
}
async function detectFigs(p) {
  const bmp = await MAG.load(2, p);
  const W = 200, H = Math.round(W * (bmp.height / bmp.width));
  const cv = new OffscreenCanvas(W, H), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0, W, H); bmp.close && bmp.close();
  const px = cx.getImageData(0, 0, W, H).data;
  const lum = new Float32Array(W * H), sat = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2]; lum[i] = 0.299 * r + 0.587 * g + 0.114 * b; sat[i] = Math.max(r, g, b) - Math.min(r, g, b); }
  // texture: how much the 3x3 neighbourhood varies; flat paper and flat tint panels score near zero
  const m = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    let mn = 255, mx = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = lum[i + dy * W + dx]; if (v < mn) mn = v; if (v > mx) mx = v; }
    if (mx - mn > 26 || (sat[i] > 60 && mx - mn > 8)) m[i] = 1;
  }
  // text is not a picture: blank out the text columns and every line of text on the page
  const boxes = (REGIONS[p] || []).map(r => [r[0] - 0.006, r[1] - 0.004, r[2] + 0.006, r[3] + 0.004]);
  let lines = [];
  try { const t = MAG.text ? await MAG.text(p) : null; if (t) lines = t.lines.filter(l => (l.text || '').trim()).map(l => ({ b: [l.x0 / t.W, l.y0 / t.H, l.x1 / t.W, l.y1 / t.H], size: l.size, text: l.text })); } catch (e) {}
  for (const l of lines) boxes.push([l.b[0] - 0.004, l.b[1] - 0.003, l.b[2] + 0.004, l.b[3] + 0.003]);
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b[0] * W)), x1 = Math.min(W - 1, Math.ceil(b[2] * W)), y0 = Math.max(0, Math.floor(b[1] * H)), y1 = Math.min(H - 1, Math.ceil(b[3] * H));
    for (let y = y0; y <= y1; y++) m.fill(0, y * W + x0, y * W + x1 + 1);
  }
  // join nearby marks (a drawing's separate strokes), then find the blobs
  const R2 = 4, d = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) for (let yy = Math.max(0, y - R2); yy <= Math.min(H - 1, y + R2); yy++) d.fill(1, yy * W + Math.max(0, x - R2), yy * W + Math.min(W - 1, x + R2) + 1);
  const seen = new Uint8Array(W * H), out = [];
  for (let s0 = 0; s0 < W * H; s0++) {
    if (!d[s0] || seen[s0]) continue;
    let x0 = W, y0 = H, x1 = 0, y1 = 0, n = 0; const st = [s0]; seen[s0] = 1;
    while (st.length) {
      const i = st.pop(), x = i % W, y = (i - x) / W;
      if (m[i]) n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * H && d[j] && !seen[j] && Math.abs((j % W) - x) <= 1) { seen[j] = 1; st.push(j); }
    }
    const bw = (x1 - x0 + 1 - 2 * R2) / W, bh = (y1 - y0 + 1 - 2 * R2) / H;
    if (bw < 0.14 || bh < 0.07 || bw * bh < 0.025) continue;
    if (n / ((x1 - x0 + 1) * (y1 - y0 + 1)) < 0.05) continue;     // a thin frame or rule, not a picture
    out.push([Math.max(0, (x0 + R2) / W), Math.max(0, (y0 + R2) / H), Math.min(1, (x1 + 1 - R2) / W), Math.min(1, (y1 + 1 - R2) / H)]);
  }
  // merge pictures that overlap or nearly touch
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < out.length && !again; i++) for (let j = i + 1; j < out.length && !again; j++) {
      const a = out[i], b = out[j];
      if (a[0] < b[2] + 0.02 && b[0] < a[2] + 0.02 && a[1] < b[3] + 0.02 && b[1] < a[3] + 0.02) {
        out[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]; out.splice(j, 1); again = true;
      }
    }
  }
  if (out.length === 1 && (out[0][2] - out[0][0]) * (out[0][3] - out[0][1]) > 0.8) return [];   // a full-page picture: the page view shows it already
  // its words: a caption just below (or else just above), and any real text inside it (a sidebar, a labelled
  // drawing's notes), but not the page's running footer, not the columns, and not a chart's tick labels
  const inCols = l => (REGIONS[p] || []).some(r => { const cx = (l.b[0] + l.b[2]) / 2, cy = (l.b[1] + l.b[3]) / 2; return cx >= r[0] - 0.01 && cx <= r[2] + 0.01 && cy >= r[1] - 0.006 && cy <= r[3] + 0.006; });
  const free = lines.filter(l => !inCols(l) && l.b[1] < 0.945 && l.b[3] > 0.04);
  const sizes = lines.map(l => l.size || 0).sort((a, b) => a - b), med = sizes[sizes.length >> 1] || 0;
  const wordy = l => l.text.trim().length >= 24 || (med && l.size >= med * 1.4);
  const block = (ls, from, dir) => { const out = []; let edge = from; for (const l of ls.sort((a, b) => dir * (a.b[1] - b.b[1]))) { const gap = dir > 0 ? l.b[1] - edge : edge - l.b[3]; if (gap > 0.022) break; out.push(l); edge = dir > 0 ? l.b[3] : l.b[1]; } return dir > 0 ? out : out.reverse(); };
  return out.sort((a, b) => a[1] - b[1] || a[0] - b[0]).map(r => {
    const across = l => l.b[0] < r[2] - 0.01 && l.b[2] > r[0] + 0.01;
    const inAll = free.filter(l => across(l) && l.b[1] >= r[1] - 0.005 && l.b[3] <= r[3] + 0.005);
    // a paragraph (3+ lines starting at the same left edge) is read whole; lone short labels are not
    const para = l => inAll.filter(o => Math.abs(o.b[0] - l.b[0]) < 0.012).length >= 3;
    const inside = inAll.filter(l => para(l) || wordy(l))
      .sort((a, b) => Math.round(a.b[0] * 8) - Math.round(b.b[0] * 8) || a.b[1] - b.b[1]);
    let cap = block(free.filter(l => across(l) && l.b[1] >= r[3] - 0.01 && l.b[1] < r[3] + 0.06), r[3] - 0.01, 1);
    if (!cap.length) cap = block(free.filter(l => across(l) && l.b[3] <= r[1] + 0.01 && l.b[3] > r[1] - 0.06), r[1] + 0.01, -1);
    return { r, cap: [...inside, ...cap].map(l => ({ box: l.b, text: l.text })) };
  });
}
// where a picture goes among the columns: after the last column that starts left of its middle,
// or first when it sits above the columns
function figSlot(fig, regs) {
  const cx = (fig.r[0] + fig.r[2]) / 2;
  if (fig.r[2] - fig.r[0] > 0.6 && fig.r[1] > 0.3) return regs.length - 1;   // a wide picture lower down: after the page's text
  if (regs.length && fig.r[3] <= Math.min(...regs.map(r => r[1])) + 0.02) return -1;
  let at = -1; regs.forEach((r, ri) => { if (r[0] <= cx) at = ri; });
  return at;
}
function stopsForSpread(k) {
  const [L, R] = pagesOfSpread(k), stops = [];
  const rl = L ? (REGIONS[L] || []) : [], rr = R ? (REGIONS[R] || []) : [];
  const fl = L ? (figsReady(L) || []) : [], fr = R ? (figsReady(R) || []) : [], late = [];   // late: pictures across both pages, shown last
  if (!rl.length && !rr.length) return [{ kind: 'spread', k }];   // art spread: show it whole
  for (const [page, side, regs, figs] of [[L, -1, rl, fl], [R, 1, rr, fr]]) {
    if (!page) continue;
    if (!regs.length) { stops.push({ kind: 'page', k, side }); continue; }
    const figAt = ri => figs.filter(f => figSlot(f, regs) === ri).forEach(f => {
      // one picture across the gutter: show both halves together, once
      const twin = side < 0 && f.r[2] > 0.95 ? fr.find(g => g.r[0] < 0.05 && Math.min(f.r[3], g.r[3]) - Math.max(f.r[1], g.r[1]) > 0.5 * Math.min(f.r[3] - f.r[1], g.r[3] - g.r[1])) : null;
      if (side > 0 && f.r[0] < 0.05 && fl.some(g => g.r[2] > 0.95 && Math.min(f.r[3], g.r[3]) - Math.max(f.r[1], g.r[1]) > 0.5 * Math.min(f.r[3] - f.r[1], g.r[3] - g.r[1]))) return;
      const st = { kind: 'fig', k, side, r: f.r, fig: f, page, twin: twin ? { side: 1, r: twin.r, fig: twin, page: R } : null };
      if (twin) late.push(st); else stops.push(st);
    });
    figAt(-1);
    regs.forEach((r, ri) => {
      let z = readZoom();
      const wpx = (r[2] - r[0]) * view.s * z;
      if (wpx > view.vw - 60) z *= (view.vw - 60) / wpx;
      const visW = (view.vh - UI.top - UI.bottom) / (view.s * z);       // world height visible
      const h = (r[3] - r[1]) * PAGE_H;
      const parts = Math.max(1, Math.ceil((h - 0.02) / (visW * 0.9)));
      for (let i = 0; i < parts; i++) stops.push({ kind: 'col', k, side, r, z, part: i, parts, visW, ri, nr: regs.length });
      figAt(ri);
    });
  }
  return stops.concat(late);
}
function applyStop(st, dur = 0.75) {
  let cam, rect, amt = 0;
  const availH = view.vh - UI.top - UI.bottom;
  if (st.kind === 'spread') { cam = { z: 1, tx: 0, ty: 0 }; }
  else if (st.kind === 'page') {
    const z = Math.min(availH / (PAGE_H * view.s), (view.vw - 60) / view.s) * 0.98;
    const cx = view.offset + st.side * 0.5;
    cam = camFor(Math.max(1, z), cx, 0, view.vw / 2, UI.top + availH / 2);
  } else if (st.kind === 'fig') {
    // a picture: fit it, with its caption, into the free part of the screen
    const area = s => { let r = s.r; for (const c of s.fig.cap || []) r = [Math.min(r[0], c.box[0]), Math.min(r[1], c.box[1]), Math.max(r[2], c.box[2]), Math.max(r[3], c.box[3])]; return pageRectWorld(s.side, r); };
    const w = area(st);
    if (st.twin) { const v = area(st.twin); w.x0 = Math.min(w.x0, v.x0); w.x1 = Math.max(w.x1, v.x1); w.y0 = Math.max(w.y0, v.y0); w.y1 = Math.min(w.y1, v.y1); }
    const fw = w.x1 - w.x0, fh = w.y0 - w.y1;
    const z = Math.max(1, Math.min(availH * 0.9 / (fh * view.s), (view.vw - 80) / (fw * view.s), 4));
    cam = camFor(z, (w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2, view.vw / 2, UI.top + availH / 2);
    rect = [w.x0 - 0.01, w.y1 - 0.01, w.x1 + 0.01, w.y0 + 0.01]; amt = 1;
  } else {
    const w = pageRectWorld(st.side, st.r), z = st.z;
    const pageW = view.s * z;
    // calm framing: keep the whole page centred when it fits, otherwise follow the column
    const pageCx = view.offset + st.side * 0.5;
    const cx = pageW <= view.vw - 40 ? pageCx : Math.min(Math.max((w.x0 + w.x1) / 2, pageCx - 0.5 + (view.vw / 2 - 20) / pageW), pageCx + 0.5 - (view.vw / 2 - 20) / pageW);
    const h = w.y0 - w.y1;
    let top;
    if (h <= st.visW * 0.95) { top = w.y0 + (st.visW - h) / 2 * Math.min(1, 0.35); }        // short block: a little air above
    else top = w.y0 + 0.015 - (h - st.visW * 0.92) * (st.parts === 1 ? 0 : st.part / (st.parts - 1));
    cam = camFor(z, cx, top, view.vw / 2, UI.top);
    rect = [w.x0 - 0.012, w.y1 - 0.012, w.x1 + 0.012, w.y0 + 0.012]; amt = 1;
  }
  tweenCam(cam, dur);
  if (rect) { if (spot.amt < 0.05) spot.rect = rect.slice(); spot.goalRect = rect; }
  spot.goalAmt = amt;
  updateReadUI(st);
}
function tweenCam(c, dur) {
  view.tween = { from: { z: view.zoom, tx: view.tx, ty: view.ty }, to: c, t: 0, dur: reduceMotion ? 0.01 : dur };
  view.zoomTarget = c.z; view.txT = c.tx; view.tyT = c.ty; view.panV = null;
  pumpLoads(); updateZoomUI(); dirty = true;
}
function prefetchFigs(k) { for (let j = Math.max(0, k - 1); j <= Math.min(LAST, k + 2); j++) for (const p of pagesOfSpread(j)) if (p && (REGIONS[p] || []).length) figsFor(p); }
function guideStart(k, idx = 0) {
  prefetchFigs(k);
  guide.on = true; guide.spread = k; guide.stops = stopsForSpread(k);
  guide.idx = Math.max(0, Math.min(guide.stops.length - 1, idx < 0 ? guide.stops.length + idx : idx));
  document.body.classList.add('reading');
  applyStop(guide.stops[guide.idx]);
}
function guideStop() {
  if (!guide.on) return;
  guide.on = false; document.body.classList.remove('reading');
  spot.goalAmt = 0; tweenCam({ z: 1, tx: 0, ty: 0 }, 0.7); updateReadUI(null);
}
function guideStep(dir) {
  if (!guide.on) { guideStart(targetSpread(), dir > 0 ? 0 : -1); return; }
  const k = targetSpread();
  if (k !== guide.spread) { guideStart(k, dir > 0 ? 0 : -1); return; }
  const ni = guide.idx + dir;
  if (ni >= 0 && ni < guide.stops.length) { guide.idx = ni; applyStop(guide.stops[ni]); return; }
  // end of the spread: turn the page and keep reading
  if (!flip(dir)) return;
  const nk = Math.max(0, Math.min(LAST, k + dir));
  prefetchFigs(nk); guide.spread = nk; guide.stops = stopsForSpread(nk); guide.idx = dir > 0 ? 0 : guide.stops.length - 1;
  spot.goalAmt = 0;
  later(() => applyStop(guide.stops[guide.idx], 0.9), 140);
}
// double-click on a column starts reading right there
function guideAt(px, py) {
  const h = hitPage(px, py); if (!h) return false;
  const k = settledSpread(); const [L, R] = pagesOfSpread(k);
  const page = h.side < 0 ? L : R; const regs = REGIONS[page] || [];
  const u = h.side < 0 ? 1 + h.x : h.x, v = (H2 - h.y) / PAGE_H;
  const ri = regs.findIndex(r => u >= r[0] - 0.01 && u <= r[2] + 0.01 && v >= r[1] - 0.01 && v <= r[3] + 0.01);
  if (ri < 0) return false;
  const stops = stopsForSpread(k);
  let idx = stops.findIndex(st => st.kind === 'col' && st.side === h.side && st.ri === ri && (st.parts === 1 || v <= st.r[1] + (st.part + 1) * (st.r[3] - st.r[1]) / st.parts));
  guideStart(k, Math.max(0, idx));
  return true;
}
// Guided reading shows where you are for a moment after each move, then gets out of the way.
// The keys are shown only the first few times guided reading is used.
let readHintT = 0, readHintSeen = 0, readHintSession = false;
try { readHintSeen = +(localStorage.getItem('mag.guideHints') || 0) || 0; } catch (e) {}
function updateReadUI(st) {
  const el = $('readHint');
  clearTimeout(readHintT);
  if (!st || !guide.on) { el.classList.remove('show'); readHintSession = false; return; }
  if (!readHintSession) { readHintSession = true; readHintSeen++; try { localStorage.setItem('mag.guideHints', String(readHintSeen)); } catch (e) {} }
  const n = guide.stops.length, i = guide.idx + 1;
  el.querySelector('.rpos').textContent = st.kind === 'col' ? `Column ${st.ri + 1} of ${st.nr} · ${st.side < 0 ? 'left' : 'right'} page` : st.kind === 'spread' ? 'Full spread' : st.kind === 'fig' ? 'Picture' : 'Full page';
  el.querySelector('.rbar i').style.width = (i / n * 100) + '%';
  el.classList.toggle('keys', readHintSeen <= 3);
  el.classList.add('show');
  readHintT = setTimeout(() => el.classList.remove('show'), readHintSeen <= 3 ? 4200 : 1800);
}
// ---------- Rendering ----------
function reversePage(p) { const r = p % 2 ? p + 1 : p - 1; return r >= 1 && r <= N_PAGES ? r : 0; }
function bindPageTex(prog, unit, name, page) {
  const e = page ? tex[page] : null;
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, e && e.t ? e.t : blankTex);
  gl.uniform1i(prog.u[name], unit);
  gl.uniform4f(prog.u[name === 'uTexA' ? 'uHasA' : 'uHasB'], e && e.t ? 1 : 0, 0, 0, 0);
}
function setCommon(prog) {
  gl.uniformMatrix4fv(prog.u.uMVP, false, view.mvp);
  if (prog.u.uCam) gl.uniform3f(prog.u.uCam, 0, view.cy, view.D);
  if (prog.u.uShadowRect) gl.uniform4f(prog.u.uShadowRect, ...SH_RECT);
  if (prog.u.uShadow) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, shA.t); gl.uniform1i(prog.u.uShadow, 2); }
  if (prog.u.uMode) gl.uniform3f(prog.u.uMode, look.w.candle, look.w.sun, look.w.news);
  if (prog.u.uNight) gl.uniform1f(prog.u.uNight, night.w);
  if (prog.u.uTime) gl.uniform1f(prog.u.uTime, simNow / 1000);
  if (prog.u.uFlick) gl.uniform3f(prog.u.uFlick, ...flick);
  if (prog.u.uPaper) { gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, paperTex); gl.uniform1i(prog.u.uPaper, 3); }
}
function renderShadow() {
  gl.bindFramebuffer(gl.FRAMEBUFFER, shA.f);
  gl.viewport(0, 0, SH_W, SH_H);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  if (turns.length) {
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(progShadow.p);
    gl.uniform4f(progShadow.u.uShadowRect, ...SH_RECT);
    gl.bindVertexArray(meshTurn.vao);
    for (const t of turns) {
      gl.uniform3f(progShadow.u.uFold, ...t.fold); gl.uniform1f(progShadow.u.uR, t.R); gl.uniform1f(progShadow.u.uArc, t.arc);
      gl.uniform1f(progShadow.u.uDir, t.dir); gl.uniform1f(progShadow.u.uOffset, view.offset);
      gl.drawElements(gl.TRIANGLES, meshTurn.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);
    // blur ping-pong
    gl.useProgram(progBlur.p); gl.bindVertexArray(clipQuad);
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, shB.f); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, shA.t);
      gl.uniform1i(progBlur.u.uTex, 0); gl.uniform2f(progBlur.u.uStep, (1.6 + i) / SH_W, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, shA.f); gl.bindTexture(gl.TEXTURE_2D, shB.t);
      gl.uniform2f(progBlur.u.uStep, 0, (1.6 + i) / SH_H); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
function drawRect(prog, x, y, w, h) {
  gl.uniform4f(prog.u.uRect, x, y, w, h);
  gl.bindVertexArray(unitQuad); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
function render() {
  computeMVP();
  renderShadow();
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.DEPTH_TEST);
  const off = view.offset;
  // extent of the book on the desk (0 = closed front, 1 = closed back)
  const sp = staticPages();
  const xmin = sp.left ? -1 : 0, xmax = sp.right ? 1 : 0;
  if (look.w.candle > 0 || look.w.sun > 0) { gl.useProgram(progDeskLight.p); setCommon(progDeskLight); drawRect(progDeskLight, -12, -9, 24, 18); }
  // desk shadow
  gl.useProgram(progDrop.p); setCommon(progDrop);
  const cx = off + (xmin + xmax) / 2, hw = (xmax - xmin) / 2;
  gl.uniform4f(progDrop.u.uBox, cx, -0.05, hw - 0.02, H2 - 0.03); gl.uniform1f(progDrop.u.uSoft, 0.16); gl.uniform1f(progDrop.u.uAlpha, 0.20 + 0.35 * look.w.antique + 0.25 * look.w.sun + 0.2 * look.w.news);
  drawRect(progDrop, cx - hw - 0.4, -H2 - 0.45, 2 * hw + 0.8, PAGE_H + 0.8);
  gl.uniform4f(progDrop.u.uBox, cx + 0.002, -0.006, hw, H2); gl.uniform1f(progDrop.u.uSoft, 0.014); gl.uniform1f(progDrop.u.uAlpha, 0.22 + 0.3 * look.w.antique + 0.2 * look.w.sun + 0.2 * look.w.news);
  drawRect(progDrop, cx - hw - 0.1, -H2 - 0.1, 2 * hw + 0.2, PAGE_H + 0.2);
  if (turns.length) { gl.useProgram(progDeskSh.p); setCommon(progDeskSh); drawRect(progDeskSh, SH_RECT[0], SH_RECT[1], SH_RECT[2], SH_RECT[3]); }
  // page stacks peeking out at the outer edges
  const settled = settledSpread();
  gl.useProgram(progStack.p); setCommon(progStack); gl.uniform1f(progStack.u.uAntique, look.w.antique);
  const rightCount = N_SHEETS - settled, leftCount = settled;
  const EDGE = 3 / view.s;   // 3 px of paper at the outer edges, in world units
  if (rightCount > 0 && xmax > 0.5) { const t = Math.max(0.6 / view.s, EDGE * rightCount / N_SHEETS);
    gl.uniform4f(progStack.u.uBox, off + 1, 0, t, 0); gl.uniform1f(progStack.u.uSide, 1);
    drawRect(progStack, off + 0.004, -H2 - t * 0.55, 1 - 0.004 + t, PAGE_H); }
  if (leftCount > 0 && xmin < -0.5) { const t = Math.max(0.6 / view.s, EDGE * leftCount / N_SHEETS);
    gl.uniform4f(progStack.u.uBox, off - 1, 0, t, 0); gl.uniform1f(progStack.u.uSide, -1);
    drawRect(progStack, off - 1 - t, -H2 - t * 0.55, 1 - 0.004 + t, PAGE_H); }
  // static pages
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.useProgram(progStatic.p); setCommon(progStatic);
  gl.bindVertexArray(meshQuad.vao);
  for (const [page, dir] of [[sp.left, -1], [sp.right, 1]]) {
    if (!page) continue;
    tex[page].used = performance.now();
    bindPageTex(progStatic, 0, 'uTexA', page); bindPageTex(progStatic, 1, 'uTexB', look.w.news > 0 ? reversePage(page) : 0);
    gl.uniform1f(progStatic.u.uDir, dir); gl.uniform1f(progStatic.u.uOffset, off); gl.uniform1f(progStatic.u.uZ, 0);
    gl.uniform4f(progStatic.u.uFocus, ...spot.rect); gl.uniform1f(progStatic.u.uFocusAmt, spot.amt);
    gl.uniform1f(progStatic.u.uAntique, look.w.antique); gl.uniform2f(progStatic.u.uSeed, page * 1.618 + 3.1, 0);
    setHighlightUniforms(progStatic, hl.on);
    gl.drawElements(gl.TRIANGLES, meshQuad.count, gl.UNSIGNED_SHORT, 0);
  }
  // turning sheets
  if (turns.length) {
    gl.useProgram(progTurn.p); setCommon(progTurn);
    gl.bindVertexArray(meshTurn.vao);
    const sorted = [...turns].sort((a, b) => a.sheet - b.sheet);
    sorted.forEach(t => {
      const up = t.dir > 0 ? sheetFront(t.sheet) : sheetBack(t.sheet);
      const down = t.dir > 0 ? sheetBack(t.sheet) : sheetFront(t.sheet);
      bindPageTex(progTurn, 0, 'uTexA', up); bindPageTex(progTurn, 1, 'uTexB', down);
      gl.uniform3f(progTurn.u.uFold, ...t.fold); gl.uniform1f(progTurn.u.uR, t.R); gl.uniform1f(progTurn.u.uArc, t.arc);
      gl.uniform1f(progTurn.u.uDir, t.dir); gl.uniform1f(progTurn.u.uOffset, off); gl.uniform1f(progTurn.u.uFocusAmt, 0);
      gl.uniform1f(progTurn.u.uAntique, look.w.antique); gl.uniform2f(progTurn.u.uSeed, up * 1.618 + 3.1, down * 1.618 + 3.1);
      setHighlightUniforms(progTurn, false);
      // flat part: lower sheets above higher ones on the right; flap: higher sheets on top on the left
      const r = t.sheet / N_SHEETS;
      gl.uniform2f(progTurn.u.uBias, 0.0015 + (1 - r) * 0.002 * (t.dir > 0 ? 1 : 0), 0.0015 + r * 0.004);
      gl.drawElements(gl.TRIANGLES, meshTurn.count, gl.UNSIGNED_SHORT, 0);
    });
  }
  gl.bindVertexArray(null);
}

// ---------- Clock: one simulated clock so recordings are deterministic ----------
let simNow = 0; const timers = [];
function later(fn, ms) { const t = { at: simNow + ms, fn }; timers.push(t); return t; }
function cancelLater(t) { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }
function runTimers() { for (const t of [...timers]) if (t.at <= simNow) { timers.splice(timers.indexOf(t), 1); t.fn(); } }
// ---------- Main loop ----------
let last = performance.now();
function update(dt) {
  dt = Math.min(dt, 1 / 20);
  simNow += dt * 1000; runTimers(); stepStrip(dt);
  for (const t of [...turns]) stepTurn(t, dt);
  // book slides to center when opened / closed
  const ot = bookOffsetTarget();
  const k = 70, c = 2 * Math.sqrt(k);
  view.offsetV += (k * (ot - view.offset) - c * view.offsetV) * dt; view.offset += view.offsetV * dt;
  if (Math.abs(ot - view.offset) < 1e-4 && Math.abs(view.offsetV) < 1e-4) { view.offset = ot; view.offsetV = 0; }
  if (view.panV && !pointer.down) {
    panBy(view.panV.x * dt, view.panV.y * dt);
    const f = Math.exp(-dt * 4.5); view.panV.x *= f; view.panV.y *= f;
    if (Math.hypot(view.panV.x, view.panV.y) < 8) view.panV = null;
  }
  // page look crossfades (the paper ages in front of you)
  { const g = nightGoal(); if (night.w !== g) { night.w += (g - night.w) * (1 - Math.exp(-dt * 3.0)); if (Math.abs(g - night.w) < 0.002) night.w = g; } }
  for (const k in look.w) { const g = look.name === k ? 1 : 0; if (look.w[k] !== g) { look.w[k] += (g - look.w[k]) * (1 - Math.exp(-dt * 2.6)); if (Math.abs(g - look.w[k]) < 0.002) look.w[k] = g; } }
  if (look.w.candle > 0) {   // the flame breathes and gutters a little
    const t = simNow / 1000;
    flick[0] = 1 + 0.055 * Math.sin(t * 7.3) + 0.035 * Math.sin(t * 12.7 + 1.3) + 0.03 * Math.sin(t * 23.1 + 0.4) * Math.sin(t * 1.7);
    flick[1] = 0.012 * Math.sin(t * 3.1) + 0.006 * Math.sin(t * 9.3); flick[2] = 0.01 * Math.sin(t * 4.3 + 2.0);
    const c = worldToScreen(view.offset * 0 - 0.62, 1.05);
    deskCandle.style.setProperty('--cx', c.x.toFixed(0) + 'px'); deskCandle.style.setProperty('--cy', c.y.toFixed(0) + 'px');
    deskCandle.style.setProperty('--fl', flick[0].toFixed(3));
  }
  // spotlight glides between columns
  const sk = 1 - Math.exp(-dt * 7);
  for (let i = 0; i < 4; i++) spot.rect[i] += (spot.goalRect[i] - spot.rect[i]) * sk;
  spot.amt += (spot.goalAmt - spot.amt) * (1 - Math.exp(-dt * 5));
  if (Math.abs(spot.amt - spot.goalAmt) < 1e-3) spot.amt = spot.goalAmt;
  // guided camera: eased glide (log-space zoom so it feels like leaning in)
  if (view.tween) {
    const tw = view.tween; tw.t = Math.min(1, tw.t + dt / tw.dur);
    const e = tw.t < 0.5 ? 4 * tw.t ** 3 : 1 - (-2 * tw.t + 2) ** 3 / 2;
    const lz0 = Math.log(tw.from.z), lz1 = Math.log(tw.to.z), z = Math.exp(lz0 + (lz1 - lz0) * e);
    // pan interpolated in world space so the glide doesn't swing
    const w0x = -tw.from.tx / tw.from.z, w1x = -tw.to.tx / tw.to.z, w0y = -tw.from.ty / tw.from.z, w1y = -tw.to.ty / tw.to.z;
    view.zoom = z; view.tx = -(w0x + (w1x - w0x) * e) * z; view.ty = -(w0y + (w1y - w0y) * e) * z;
    if (tw.t >= 1) { view.tween = null; view.zoom = tw.to.z; view.tx = tw.to.tx; view.ty = tw.to.ty; }
    dirty = true;
  }
  // zoom easing
  const zk = view.tween ? 0 : 1 - Math.exp(-dt * 14);
  view.zoom += (view.zoomTarget - view.zoom) * zk; view.tx += (view.txT - view.tx) * zk; view.ty += (view.tyT - view.ty) * zk;
  if (Math.abs(view.zoom - view.zoomTarget) < 1e-4) view.zoom = view.zoomTarget;
  if (mark.box) positionMark();
  return turns.length > 0 || view.offset !== ot || Math.abs(view.zoom - view.zoomTarget) > 1e-4 || Math.abs(view.tx - view.txT) > 1e-5 || Math.abs(view.ty - view.tyT) > 1e-5 || !!view.panV || !!stripAnim || !!view.tween || lookMoving() || night.w !== nightGoal() || look.w.candle > 0 || look.w.sun > 0 || Math.abs(spot.amt - spot.goalAmt) > 1e-3 || (spot.amt > 0 && Math.abs(spot.rect[0] - spot.goalRect[0]) + Math.abs(spot.rect[1] - spot.goalRect[1]) > 1e-4);
}
function frame(now) {
  const dt = (now - last) / 1000; last = now;
  const moving = update(dt);
  if (moving || dirty || (hlDirty && now - lastHlDraw >= 1000 / HL_FPS - 2)) { render(); dirty = false; hlDirty = false; lastHlDraw = now; }
  requestAnimationFrame(frame);
}

// ---------- Input ----------
const pointer = { down: false, id: null, x: 0, y: 0, sx: 0, sy: 0, turn: null, pan: false, moved: false, lastT: 0, hist: [] };
function hitPage(px, py) {
  const w = screenToWorld(px, py);
  const x = w.x - view.offset, y = w.y;
  if (Math.abs(y) > H2) return null;
  const k = settledSpread();
  if (x >= 0 && x <= 1 && k < LAST) return { side: 1, x, y };
  if (x < 0 && x >= -1 && k > 0) return { side: -1, x, y };
  return null;
}
function localOf(px, py, dir) {
  const w = screenToWorld(px, py);
  return { x: (w.x - view.offset) * dir, y: w.y };
}
function setCursorClass(c) { canvas.className = c; }
function hoverUpdate(px, py) {
  const lk = pointer.down ? null : linkAt(px, py);
  linkHover(lk, px, py);
  if (lk) { setCursorClass('golink'); endPeek(); return; }
  if (view.zoomTarget > 1.01) { setCursorClass('pan'); return; }
  const h = hitPage(px, py);
  // edge chevrons
  $('hintL').classList.toggle('show', px < view.vw * 0.12 && targetSpread() > 0);
  $('hintR').classList.toggle('show', px > view.vw * 0.88 && targetSpread() < LAST);
  if (!h) { setCursorClass(turnZone(px, py) ? 'grab' : ''); endPeek(); fakeCursor(''); return; }
  const outer = !!turnZone(px, py);
  setCursorClass(outer ? 'grab' : 'zoomin');
  fakeCursor(outer ? 'hand' : '');
  // corner peek
  const nearCorner = Math.abs(h.x) > 0.86 && Math.abs(h.y) > H2 - 0.2;
  if (nearCorner && !pointer.down) startPeek(h); else endPeek();
}
function startPeek(h) {
  if (reduceMotion) return;
  const dir = h.side;
  const s = dir > 0 ? nextSheetForward() : nextSheetBackward();
  if (s < 0) return;
  if (turns.some(q => q.mode !== 'peek')) return;
  let t = turns.find(q => q.mode === 'peek' && q.sheet === s && q.dir === dir) || null;
  dropPeeks(t);
  const cy = h.y > 0 ? H2 : -H2;
  if (!t) t = makeTurn(s, dir, { x: 1, y: cy }, 'peek');
  t.peekOut = false;
  // follow the pointer a little: the corner lifts toward it
  const lx = Math.abs(h.x), ly = h.y;
  t.aim = { x: Math.min(0.93, lx - 0.06), y: cy - Math.sign(cy) * Math.max(0.035, H2 - Math.abs(ly) + 0.03) };
  constrain(t, t.aim);
}
function endPeek() {
  for (const t of turns) if (t.mode === 'peek' && !t.peekOut) { t.peekOut = true; t.aim = { x: t.P0.x, y: t.P0.y }; }
}

// Touch: two fingers pinch-zoom around the point between them and drag the page around while they do,
// exactly like a photo on a phone. The page under the fingers stays under the fingers.
const touchPts = new Map();
let pinch = null, lastTap = null, lastPtrType = 'mouse';
const midOf = () => { const [a, b] = [...touchPts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) }; };
function startPinch() {
  // a turn the first finger had started is taken back: the reader wanted to zoom, not turn
  const t = pointer.turn;
  if (t) { t.mode = 'release'; t.target = 'cancel'; t.stiff = 1.6; pointer.turn = null; updateUI(); }
  endPeek(); dropPeeks();
  if (swipe) swipe = null;
  pointer.down = false; pointer.pan = false;
  const m = midOf();
  if (view.tween) { view.tween = null; view.zoomTarget = view.zoom; view.txT = view.tx; view.tyT = view.ty; }
  view.panV = null;
  // the spot of the page under the fingers, in unzoomed screen units: it is pinned to the fingers for the whole
  // pinch, so even while the spread is held centred (it still fits the screen) nothing drifts once it can move
  const nx = m.x / view.vw * 2 - 1, ny = 1 - m.y / view.vh * 2;
  pinch = { d0: m.d, z0: view.zoomTarget, ax: (nx - view.tx) / view.zoom, ay: (ny - view.ty) / view.zoom };
}
function movePinch() {
  const m = midOf();
  const z = Math.max(1, Math.min(5, pinch.z0 * m.d / pinch.d0));
  setZoom(z, m.x, m.y, true);
  const nx = m.x / view.vw * 2 - 1, ny = 1 - m.y / view.vh * 2;
  const [tx, ty] = clampPan(z, nx - z * pinch.ax, ny - z * pinch.ay);
  view.tx = view.txT = tx; view.ty = view.tyT = ty; dirty = true;
  setCursorClass('panning');
}
function endPinch() {
  pinch = null;
  if (view.zoomTarget < 1.1) setZoom(1); else { pumpLoads(); updateZoomUI(); }
}
canvas.addEventListener('pointerdown', e => {
  lastPtrType = e.pointerType || 'mouse';
  if (e.pointerType === 'touch') {
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPts.size >= 2) { try { canvas.setPointerCapture(e.pointerId); } catch (er) {} if (touchPts.size === 2) startPinch(); return; }
    if (pinch) return;
  }
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  Object.assign(pointer, { down: true, id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, turn: null, pan: false, hist: [] });
  fakeCursor('hand', true);
  if (view.zoomTarget > 1.01) { pointer.pan = true; setCursorClass('panning'); return; }
  const h = hitPage(e.clientX, e.clientY);
  if (!h) return;
  pointer.hit = h;
  const pk = turns.find(t => t.mode === 'peek' && t.dir === h.side);
  if (pk) { pk.mode = 'drag'; pk.aim = localOf(e.clientX, e.clientY, h.side); pointer.turn = pk; setCursorClass('grabbing'); }
});
canvas.addEventListener('pointermove', e => {
  if (touchPts.has(e.pointerId)) { touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pinch && touchPts.size >= 2) { movePinch(); return; } if (pinch) return; }
  if (pointer.down && e.pointerId !== pointer.id) return;
  moveFake(e.clientX, e.clientY); wake();
  if (!pointer.down) { if (e.pointerType === 'touch') return; pointer.x = e.clientX; pointer.y = e.clientY; hoverUpdate(e.clientX, e.clientY); return; }
  const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y;
  pointer.x = e.clientX; pointer.y = e.clientY;
  const now = simNow;
  pointer.hist.push([now, e.clientX, e.clientY]); if (pointer.hist.length > 8) pointer.hist.shift();
  if (Math.hypot(e.clientX - pointer.sx, e.clientY - pointer.sy) > (e.pointerType === 'touch' ? 10 : 4)) pointer.moved = true;   // a fingertip wobbles more than a mouse
  if (pointer.pan) { panBy(dx, dy); return; }
  if (!pointer.turn && pointer.moved && pointer.hit) {
    const h = pointer.hit;
    const towardSpine = (e.clientX - pointer.sx) * -h.side > 0;
    if (!towardSpine && Math.abs(h.x) < 0.95) { pointer.hit = null; return; }
    dropPeeks();
    const s = h.side > 0 ? nextSheetForward() : nextSheetBackward();
    if (s < 0) return;
    const P0 = { x: Math.abs(h.x), y: h.y };
    // grabbing near an edge snaps the grab point to the edge for a natural curl
    if (P0.x > 0.8) P0.x = 1;
    const t = makeTurn(s, h.side, P0, 'drag');
    pointer.turn = t; setCursorClass('grabbing');
  }
  if (pointer.turn) {
    const t = pointer.turn;
    const L = localOf(e.clientX, e.clientY, t.dir);
    t.aim = constrain(t, { x: L.x + (t.P0.x - Math.abs(pointer.hit ? pointer.hit.x : t.P0.x)) , y: L.y });
    dirty = true;
  }
});
function endPointer(e) {
  if (touchPts.delete(e.pointerId) && pinch) { if (touchPts.size < 2) endPinch(); return; }
  if (!pointer.down || e.pointerId !== pointer.id) return;
  pointer.down = false; fakeCursor('hand', false);
  // a double tap with a finger does what a double-click does (zoom into the column or the page, or back out)
  if (e.pointerType === 'touch' && e.type === 'pointerup' && !pointer.moved && !pointer.turn) {
    const now = simNow;
    if (lastTap && now - lastTap.at < 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
      lastTap = null; pointer.pan = false; setCursorClass(view.zoomTarget > 1.01 ? 'pan' : '');
      onDouble(e.clientX, e.clientY); return;
    }
    lastTap = { at: now, x: e.clientX, y: e.clientY };
    // full-height view: a tap on the bottom edge, or on the desk beside the pages, brings the toolbar back;
    // a tap anywhere else puts it away again
    if (fv.on) {
      const desk = !hitPage(e.clientX, e.clientY) && !turnZone(e.clientX, e.clientY) && view.zoomTarget <= 1.01;
      if (e.clientY > innerHeight - 56 || desk) { if (desk && document.body.classList.contains('chrome')) hideChrome(true); else showChrome(); return; }
      if (document.body.classList.contains('chrome')) hideChrome(true);
    }
  }
  if (pointer.pan) {
    pointer.pan = false; setCursorClass('pan');
    if (!pointer.moved && followLinkAt(e.clientX, e.clientY)) return;
    if (!pointer.moved && guide.on) { guideAt(e.clientX, e.clientY); return; }
    const h = pointer.hist;
    if (h.length >= 2) { const a = h[0], b = h[h.length - 1], d = (b[0] - a[0]) / 1000;
      if (d > 0 && simNow - b[0] < 80) view.panV = { x: (b[1] - a[1]) / d, y: (b[2] - a[2]) / d }; }
    return;
  }
  const t = pointer.turn;
  if (t) {
    // fling velocity from recent pointer history (px/s, toward spine positive)
    let vx = 0; const h = pointer.hist;
    if (h.length >= 2) { const a = h[0], b = h[h.length - 1]; const dtt = (b[0] - a[0]) / 1000; if (dtt > 0) vx = (b[1] - a[1]) / dtt * -t.dir; }
    const flick = vx > 380, back = vx < -380;
    const complete = !back && (flick || t.progress > 0.42);
    t.mode = 'release'; t.target = complete ? 'complete' : 'cancel';
    t.V.x *= 0.6; t.V.y *= 0.6; t.stiff = complete ? 1.1 : 1.6;
    if (complete) playFlip(0.8);
    pointer.turn = null; setCursorClass('grab'); updateUI();
    return;
  }
  if (!pointer.moved && followLinkAt(e.clientX, e.clientY)) return;
  if (!pointer.moved && guide.on) { guideAt(e.clientX, e.clientY); return; }
  if (!pointer.moved) {
    const z = turnZone(e.clientX, e.clientY);
    if (z && lastClickTurn && simNow - lastClickTurn.at < 450) return;   // second click of a double-click
    if (z) {
      const y = z.y;
      if (flip(z.side, { y: y < 0 ? -H2 * 0.62 : H2 * 0.62, lift: y < 0 ? H2 * 0.55 : -H2 * 0.55 }))
        lastClickTurn = { at: simNow, sheetTurn: turns.filter(t => t.dir === z.side && t.target === 'complete').sort((a, b) => a.progress - b.progress)[0] };
    }
  }
}
// Clicking turns the page only in the outer margin (beyond the text) or on the desk right beside it
let lastClickTurn = null;
const TURN_MARGIN = 0.06;
function turnZone(px, py) {
  if (view.zoomTarget > 1.01) return null;
  const w = screenToWorld(px, py), x = w.x - view.offset, y = w.y;
  if (Math.abs(y) > H2 + 0.05) return null;
  const k = settledSpread();
  const rightEdge = k === LAST ? 0 : 1, leftEdge = k === 0 ? 0 : -1;
  if (k < LAST && x > rightEdge - TURN_MARGIN && x < rightEdge + 0.16) return { side: 1, y };
  if (k > 0 && x < leftEdge + TURN_MARGIN && x > leftEdge - 0.16) return { side: -1, y };
  return null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => { linkHover(null); if (!pointer.down) { endPeek(); $('hintL').classList.remove('show'); $('hintR').classList.remove('show'); } });
canvas.addEventListener('dblclick', e => {
  if (lastPtrType === 'touch') return;   // fingers: the double tap is caught in endPointer, so it isn't done twice
  onDouble(e.clientX, e.clientY);
});
function onDouble(cx, cy) {
  const e = { clientX: cx, clientY: cy };
  if (linkAt(e.clientX, e.clientY)) return;   // a double-click on a link is just a click
  // if the first click of this double-click started a turn, take it back: the reader wanted to zoom
  if (lastClickTurn && simNow - lastClickTurn.at < 450) {
    const t = lastClickTurn.sheetTurn;
    if (t && turns.includes(t)) { t.mode = 'release'; t.target = 'cancel'; t.stiff = 2; t.V.x = t.V.y = 0; }
    lastClickTurn = null; updateUI();
    if (prefs.guided) later(() => guideAt(e.clientX, e.clientY) || zoomAtPoint(e.clientX, e.clientY), 260);
    else later(() => zoomAtPoint(e.clientX, e.clientY), 260);
    return;
  }
  if (guide.on) {   // while listening, a double-click on a column reads from there instead of stopping
    if (document.body.classList.contains('listening') && guideAt(e.clientX, e.clientY)) return;
    guideStop(); return;
  }
  if (view.zoomTarget > 1.01) { setZoom(1); return; }
  if (prefs.guided && guideAt(e.clientX, e.clientY)) return;
  zoomAtPoint(e.clientX, e.clientY);
}
function zoomAtPoint(px, py) {
  const h = hitPage(px, py);
  if (!h) return false;
  setZoom(viewZoom(), px, py);
  const w = screenToWorld(px, py);
  focusWorld(view.offset + (h.side > 0 ? 0.5 : -0.5), w.y, view.vw / 2, py);
  return true;
}
// Wheel: pinch to zoom, two-finger swipe to turn, scroll to pan when zoomed
let swipe = null, wheelLock = 0;
canvas.addEventListener('wheel', e => {
  e.preventDefault(); wake();
  let dx = e.deltaX, dy = e.deltaY;
  if (e.deltaMode === 1) { dx *= 16; dy *= 16; }
  if (e.ctrlKey || e.metaKey) { setZoom(view.zoomTarget * Math.exp(-dy * (e.deltaMode === 1 ? 0.004 : 0.011)), e.clientX, e.clientY); return; }
  if (view.zoomTarget > 1.01) { panBy(-dx, -dy); return; }
  const now = simNow;
  if (Math.abs(dx) > Math.abs(dy) * 1.2 || swipe) {
    // interactive horizontal swipe drives the page directly
    if (!swipe) {
      const dir = dx > 0 ? 1 : -1;
      endPeek();
      if (turns.some(t => t.mode === 'drag')) return;
      dropPeeks();
      const s = dir > 0 ? nextSheetForward() : nextSheetBackward();
      if (s < 0) return;
      const t = makeTurn(s, dir, { x: 1, y: -H2 * 0.6 }, 'swipe');
      swipe = { t, acc: 0, dir, last: now, v: 0 };
    }
    const sw = swipe;
    const step = dx * sw.dir / (view.s * 1.15);
    sw.acc = Math.max(-0.05, sw.acc + step);
    sw.v = sw.v * 0.6 + step / Math.max(1, now - sw.last) * 1000 * 0.4; sw.last = now;
    const p = Math.min(1, sw.acc);
    sw.t.aim = constrain(sw.t, { x: 1 - 2 * p, y: -H2 * 0.6 + H2 * 0.45 * Math.sin(Math.PI * p) });
    if (sw.timer) cancelLater(sw.timer);
    sw.timer = later(() => {
      const t = sw.t; swipe = null;
      const complete = sw.v > 0.25 || (sw.v > -0.25 && t.progress > 0.35);
      t.mode = 'release'; t.target = complete ? 'complete' : 'cancel'; t.stiff = 1.2;
      if (complete) playFlip(0.7);
      updateUI();
    }, 110);
    return;
  }
  // vertical mouse wheel: one page per notch-gesture
  if (now < wheelLock) return;
  if (Math.abs(dy) > 4) { flip(dy > 0 ? 1 : -1); wheelLock = now + 380; }
}, { passive: false });

addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (window.LIB && LIB.isOpen()) return;
  wake();
  const k = e.key;
  if (k === ' ' && !anyPanel()) { e.preventDefault(); prefs.guided ? guideStep(e.shiftKey ? -1 : 1) : readOn(e.shiftKey ? -1 : 1); }
  else if (guide.on && (k === 'ArrowDown' || k === 'ArrowRight' || k === 'PageDown' || k === 'j')) { e.preventDefault(); guideStep(1); }
  else if (guide.on && (k === 'ArrowUp' || k === 'ArrowLeft' || k === 'PageUp' || k === 'k')) { e.preventDefault(); guideStep(-1); }
  else if (k === 'r') { e.preventDefault(); setGuided(!prefs.guided); }
  else if (k === 'Enter' && prefs.guided) { e.preventDefault(); guide.on ? guideStop() : guideStep(1); }
  else if (k === 'Escape' && guide.on) { guideStop(); }
  else if ((k === 'ArrowRight' || k === 'PageDown') && !anyPanel()) { e.preventDefault();
    if (flip(1) && view.zoomTarget > 1.01) later(() => focusWorld(view.offset - 0.5, H2, view.vw / 2, 48), 30); }
  else if ((k === 'Backspace' || (k === 'ArrowLeft' && e.altKey)) && backStack.length) { e.preventDefault(); goBack(); }
  else if ((k === 'ArrowLeft' || k === 'PageUp') && !anyPanel()) { e.preventDefault();
    if (flip(-1) && view.zoomTarget > 1.01) later(() => focusWorld(view.offset - 0.5, H2, view.vw / 2, 48), 30); }
  else if (k === 'ArrowDown' && view.zoomTarget > 1.01) { e.preventDefault(); panBy(0, -view.vh * 0.25); }
  else if (k === 'ArrowUp' && view.zoomTarget > 1.01) { e.preventDefault(); panBy(0, view.vh * 0.25); }
  else if (k === 'Home') goTo(0);
  else if (k === 'End') goTo(LAST);
  else if (k === '+' || k === '=') setZoom(view.zoomTarget * 1.4, pointer.x || null, pointer.y || null);
  else if (k === 'z') { if (view.zoomTarget > 1.01) setZoom(1); else if (!zoomAtPoint(pointer.x, pointer.y)) setZoom(viewZoom()); }
  else if (k === '-' || k === '_') setZoom(view.zoomTarget / 1.4);
  else if (k === '0') setZoom(1);
  else if (k === 'Escape') { if (anyPanel()) closePanels(); else setZoom(1); }
  else if (k === 'c' || k === 't') togglePanel('toc');
  else if (k === 'g') togglePanel('grid');
  else if (k === 'f') toggleFull();
  else if (k === 'v') setFullView(!fv.on);
  else if (k === 'm') setLook(LOOKS[(LOOKS.indexOf(look.name) + 1) % LOOKS.length]);
  else if (k === 's') toggleSound();
  else if (k === 'a' && window.READ) { e.preventDefault(); READ.toggle(); }
  else if (k === 'n' && look.name === 'gallery') setNight(!night.on);
});

// ---------- UI ----------
function folioText(k) {
  const [l, r] = pagesOfSpread(k);
  if (KIND === 'paper') return k === 0 ? `Page 1 of ${N_PAGES - (MAG.blank ? 1 : 0)}` : k === LAST ? `Page ${l} of ${N_PAGES - (MAG.blank ? 1 : 0)}` : `Pages ${l}–${MAG.blank && r === N_PAGES ? l : r} of ${N_PAGES - (MAG.blank ? 1 : 0)}`;
  if (k === 0) return 'Cover';
  if (k === LAST) return 'Back cover';
  return `${l}–${r} of ${N_PAGES}`;
}
function articleAt(k) {
  const [l, r] = pagesOfSpread(k); const p = Math.max(l, r);
  let found = null;
  for (const [, arts] of TOC) for (const a of arts) if (a[0] <= p) found = a;
  return k < 2 ? null : found;
}
function updateUI() {
  const k = targetSpread();
  // the 'of 128' and 'Pages' parts can fold away on a phone-sized toolbar
  $('folio').innerHTML = folioText(k).replace(/^(Pages? )/, '<span class="fx">$1</span>').replace(/ (of \d+)$/, '<span class="fx"> $1</span>');
  $('progFill').style.width = (k / LAST * 100) + '%';
  strip.querySelectorAll('.here').forEach(b => b.classList.remove('here'));
  const sb = strip.querySelector(`[data-k="${k}"]`); if (sb) { sb.classList.add('here'); sb.setAttribute('aria-selected', 'true'); }
  centerStrip(k);
  $('bPrev').disabled = k === 0; $('bNext').disabled = k === LAST;
  if (!REC) try { history.replaceState(null, '', k ? '#page-' + Math.max(1, pagesOfSpread(k)[0]) : location.pathname + location.search); } catch (e) {}
  document.querySelectorAll('.art').forEach(el => el.classList.toggle('here', articleAt(k) && +el.dataset.p === articleAt(k)[0]));
}
function updateZoomUI() {
  const z = view.zoomTarget;
  $('zoomBadge').hidden = z <= 1.01; $('zoomPct').textContent = Math.round(z * 100) + '%';
  $('bZoomOut').disabled = z <= 1.01; $('bZoomIn').disabled = z >= 4.99;
  hoverUpdate(pointer.x, pointer.y);
  if (z <= 1.01) setTimeout(evict, 600);
}
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TH_ROWS = Math.ceil(N_PAGES / TH.cols);
function thumbStyle(p, w) {
  const i = p - 1, sc = w / TH.w, h = Math.round(w * PAGE_H);
  return `width:${w}px;height:${h}px;background-image:url(&quot;${TH.url}&quot;);background-size:${TH.cols * TH.w * sc}px ${TH_ROWS * TH.h * sc}px;background-position:${-(i % TH.cols) * TH.w * sc}px ${-Math.floor(i / TH.cols) * TH.h * sc}px`;
}
const WORDS = {
  magazine: { toc: 'In this issue', none: 'This magazine has no contents list, and no headlines could be found in it. Use All pages to browse it.' },
  book: { toc: 'Contents', none: 'This book has no contents list, and no chapter titles could be found in it. Use All pages to browse it.' },
  paper: { toc: 'Outline', none: 'No section headings could be found in this paper. Use All pages to browse it.' },
};
function buildToc() {
  const W = WORDS[KIND] || WORDS.magazine;
  $('toc').querySelector('.phead h2').textContent = W.toc; $('toc').setAttribute('aria-label', W.toc);
  $('toc').classList.toggle('paper', KIND === 'paper');
  let h = '';
  for (const [sect, arts] of TOC) {
    if (sect) h += `<div class="sect">${esc(String(sect).toUpperCase())}</div>`;
    const figs = sect === 'Figures and tables'; if (figs) h += '<div class="figs">';
    for (const [p, title, by, depth, y] of arts) {
      const lab = MAG.label ? MAG.label(p) : p;
      const sub = KIND === 'paper' && depth > 0;
      h += `<button class="art${sub ? ' sub' : ''}${sub && depth > 1 ? ' d2' : ''}" data-p="${p}"${y != null ? ` data-y="${y}"` : ''}>${KIND === 'paper' ? '' : `<i style="${thumbStyle(p, 52)}"></i>`}<span><b>${esc(title)}</b>${by ? `<small>${esc(by)}</small>` : ''}</span><em>${esc(lab)}</em></button>`;
    }
  }
  h = h.replace(/<div class="figs">([^]*)$/, (m, rest) => '<div class="figs">' + rest + '</div>');
  if (!h) h = `<p class="empty">${esc(W.none)}</p>`;
  $('tocList').innerHTML = h;
}
$('tocList').addEventListener('click', e => {
  const b = e.target.closest('.art'); if (!b) return; closePanels();
  const p = +b.dataset.p, y = b.dataset.y != null ? +b.dataset.y : null;
  if (KIND === 'paper' && y != null) { const cap = !!b.closest('.figs'); pushBack(); jumpTo(p, y, { zoom: true, anchor: cap ? 'caption' : null, mark: [0.04, Math.max(0, y - 0.006), 0.96, y + (cap ? 0.045 : 0.03)] }); return; }
  setZoom(1); goTo(spreadOfPage(p));
});

// ---------- Links inside the PDF: citations, figures, sections, web addresses ----------
let LINKS = {};
Promise.resolve(MAG.links ? MAG.links() : {}).then(j => { LINKS = j || {}; }).catch(() => {});
const backStack = [];
function pageUV(px, py) {
  const h = hitPage(px, py); if (!h) return null;
  if (turns.some(t => t.mode !== 'peek')) return null;
  const k = settledSpread(); const [L, R] = pagesOfSpread(k);
  const page = h.side < 0 ? L : R; if (!page) return null;
  return { page, side: h.side, u: h.side < 0 ? 1 + h.x : h.x, v: (H2 - h.y) / PAGE_H };
}
function linkAt(px, py) {
  if (anyPanel() || (window.LIB && LIB.isOpen())) return null;
  const q = pageUV(px, py); if (!q) return null;
  const ls = LINKS[q.page]; if (!ls) return null;
  const pad = 0.002;
  let best = null, area = 1e9;
  for (const l of ls) if (q.u >= l[0] - pad && q.u <= l[2] + pad && q.v >= l[1] - pad && q.v <= l[3] + pad) { const a = (l[2] - l[0]) * (l[3] - l[1]); if (a < area) { area = a; best = l; } }
  return best ? { l: best, page: q.page } : null;
}
function followLinkAt(px, py) {
  const hit = linkAt(px, py); if (!hit) return false;
  linkHover(null);
  const l = hit.l;
  if (typeof l[4] === 'string') { window.open(l[4], '_blank', 'noopener'); return true; }
  const [, , , , tp, tv, tu, kind, box] = l;
  pushBack();
  jumpTo(tp, tv, { u: tu, mark: box || (tv != null ? [0.05, Math.max(0, tv - 0.005), 0.95, tv + 0.04] : null) });
  return true;
}
function pushBack() {
  backStack.push({ k: targetSpread(), z: view.zoomTarget, tx: view.txT, ty: view.tyT });
  if (backStack.length > 40) backStack.shift();
  showBack();
}
function showBack() {
  const b = $('backPill'); if (!b) return;
  const top = backStack[backStack.length - 1];
  if (!top) { b.classList.remove('show'); return; }
  const [l, r] = pagesOfSpread(top.k);
  b.querySelector('span').textContent = top.k === 0 ? 'Back to the start' : `Back to page ${MAG.label ? (MAG.label(l || r) || (l || r)) : (l || r)}`;
  b.classList.add('show');
}
function goBack() {
  const s = backStack.pop(); showBack(); if (!s) return;
  if (guide.on) guideStop();
  const n = Math.abs(s.k - targetSpread());
  if (n) { if (s.z <= 1.01) setZoom(1); goTo(s.k); }
  later(() => { if (s.z > 1.01) { view.tween = null; view.zoomTarget = s.z; view.txT = s.tx; view.tyT = s.ty; pumpLoads(); updateZoomUI(); dirty = true; } else setZoom(1); }, n === 0 ? 0 : n <= 2 ? n * 110 + 480 : 6 * 85 + 650);
}
// go to a spot on a page; if reading zoomed in, keep reading zoomed in, with the spot near the top
function jumpTo(p, v, opts = {}) {
  p = Math.max(1, Math.min(N_PAGES, p));
  const k = spreadOfPage(p), n = Math.abs(k - targetSpread());
  const zoomed = view.zoomTarget > 1.01 || opts.zoom;
  if (guide.on) guideStop();
  if (n) goTo(k);
  later(() => {
    if (zoomed) {
      // no vertical spot (a link to a whole page): show the top of that page
      const vv = v == null ? 0.02 : v;
      setZoom(Math.max(view.zoomTarget, viewZoom()));
      // centre the page when it fits across the screen; otherwise aim at the spot's column
      const off = k === 0 ? -0.5 : k === LAST ? 0.5 : 0, left = off + (p % 2 ? 0 : -1);
      const fits = view.s * view.zoomTarget <= view.vw - 40;
      const cx = left + (fits || opts.u == null ? 0.5 : Math.max(0, Math.min(1, opts.u + 0.18)));
      // a figure's caption sits under the figure: land so the picture above it shows too
      const sy = opts.anchor === 'caption' ? view.vh * 0.62 : Math.max(64, view.vh * 0.16);
      focusWorld(cx, H2 - Math.max(0, vv - 0.02) * PAGE_H, view.vw / 2, sy);
    }
    if (opts.mark) markBox(p, opts.mark);
  }, n === 0 ? 0 : n <= 2 ? n * 110 + 480 : 6 * 85 + 650);
}
// a soft highlighter sweep over where the link landed
const mark = { el: null, p: 0, box: null, until: 0 };
function markBox(p, box) {
  if (!mark.el) { mark.el = document.createElement('div'); mark.el.className = 'linkmark'; document.body.appendChild(mark.el); }
  mark.p = p; mark.box = box; mark.until = simNow + 2600;
  mark.el.classList.remove('on'); void mark.el.offsetWidth; mark.el.classList.add('on');
  positionMark();
}
function positionMark() {
  if (!mark.el || !mark.box) return;
  if (simNow > mark.until) { mark.el.classList.remove('on'); mark.box = null; return; }
  const k = settledSpread(), [L, R] = pagesOfSpread(k);
  if (mark.p !== L && mark.p !== R) { mark.el.style.opacity = '0'; return; }
  mark.el.style.opacity = '';
  const ox = view.offset + (mark.p === R ? 0 : -1), b = mark.box;
  const a = worldToScreen(ox + b[0], H2 - b[1] * PAGE_H), c = worldToScreen(ox + b[2], H2 - b[3] * PAGE_H);
  mark.el.style.transform = `translate(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px)`;
  mark.el.style.width = Math.max(4, c.x - a.x).toFixed(1) + 'px'; mark.el.style.height = Math.max(4, c.y - a.y).toFixed(1) + 'px';
}
// hovering a link shows where it goes: a clipping of the target (the reference, the figure), or the web address
const peekCard = { el: null, key: null, t: null, bm: new Map() };
function pageBitmap(p) {
  if (!peekCard.bm.has(p)) { peekCard.bm.set(p, Promise.resolve(MAG.load(2, p)).catch(() => null)); if (peekCard.bm.size > 6) peekCard.bm.delete(peekCard.bm.keys().next().value); }
  return peekCard.bm.get(p);
}
function linkHover(hit, px, py) {
  const key = hit ? hit.page + ':' + hit.l.slice(0, 4).join(',') : null;
  if (key === peekCard.key) { if (hit && peekCard.el && peekCard.el.classList.contains('show')) placePeek(px, py); return; }
  peekCard.key = key; if (peekCard.t) { clearTimeout(peekCard.t); peekCard.t = null; }
  if (peekCard.el) peekCard.el.classList.remove('show');
  if (!hit) return;
  peekCard.t = setTimeout(() => showPeek(hit, px, py, key), 260);
}
async function showPeek(hit, px, py, key) {
  if (!peekCard.el) { peekCard.el = document.createElement('div'); peekCard.el.className = 'linkpeek'; peekCard.el.setAttribute('role', 'tooltip'); document.body.appendChild(peekCard.el); }
  const el = peekCard.el, l = hit.l;
  el.textContent = '';
  const head = document.createElement('div'); head.className = 'lphead'; el.appendChild(head);
  if (typeof l[4] === 'string') {
    let host = l[4]; try { const u = new URL(l[4]); host = u.protocol === 'mailto:' ? u.pathname : u.host + (u.pathname.length > 1 ? u.pathname : ''); } catch (e) {}
    head.textContent = 'Opens in a new tab';
    const t = document.createElement('div'); t.className = 'lpurl'; t.textContent = host.length > 80 ? host.slice(0, 78) + '…' : host; el.appendChild(t);
  } else {
    const [, , , , tp, tv, , kind, box] = l;
    const what = { cite: 'Reference', fig: 'Figure', eq: 'Equation', sec: 'Section' }[kind] || 'Link';
    const lab = MAG.label ? (MAG.label(tp) || tp) : tp;
    head.innerHTML = `<b></b><span></span>`; head.querySelector('b').textContent = what; head.querySelector('span').textContent = `page ${lab} · click to go there`;
    if (box) {
      const bm = await pageBitmap(tp);
      if (peekCard.key !== key) return;
      if (bm) {
        const W = bm.width, H = bm.height, sx = box[0] * W, sy = box[1] * H, sw = (box[2] - box[0]) * W, sh = (box[3] - box[1]) * H;
        const maxW = Math.min(460, innerWidth - 40), maxH = 300;
        const sc = Math.min(maxW / sw, maxH / sh, kind === 'fig' ? 1 : 0.8);
        const c = document.createElement('canvas'); const dpr = Math.min(2, devicePixelRatio || 1);
        c.width = Math.round(sw * sc * dpr); c.height = Math.round(sh * sc * dpr); c.style.width = Math.round(sw * sc) + 'px'; c.style.height = Math.round(sh * sc) + 'px';
        const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(bm, sx, sy, sw, sh, 0, 0, c.width, c.height);
        el.appendChild(c);
      }
    }
  }
  if (peekCard.key !== key) return;
  el.classList.add('show'); placePeek(px, py);
}
function placePeek(px, py) {
  const el = peekCard.el; if (!el) return;
  const r = el.getBoundingClientRect();
  let x = px + 16, y = py + 20;
  if (x + r.width > innerWidth - 12) x = Math.max(12, px - r.width - 16);
  if (y + r.height > innerHeight - 12) y = Math.max(12, py - r.height - 16);
  el.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
}
if ($('backPill')) $('backPill').addEventListener('click', goBack);
// The library fills in contents and links for items added before they existed
window.READER = { refresh({ toc, kind, links }) { if (toc) TOC = toc; if (kind) KIND = kind; if (links) LINKS = links; buildToc(); updateUI(); } };
function buildGrid() {
  let h = '';
  for (let k = 0; k <= LAST; k++) {
    const [l, r] = pagesOfSpread(k);
    const imgs = [l, r].filter(Boolean).map(p => `<i style="${thumbStyle(p, 80)}"></i>`).join('');
    h += `<button class="sp" data-k="${k}"><div>${imgs}</div><span>${folioText(k).replace(' of ' + N_PAGES, '')}</span></button>`;
  }
  $('gridList').innerHTML = h;
  $('gridList').addEventListener('click', e => { const b = e.target.closest('.sp'); if (!b) return; closePanels(); setZoom(1); later(() => goTo(+b.dataset.k), 250); });
}
function anyPanel() { return !$('toc').hidden || !$('grid').hidden; }
function togglePanel(id) {
  const el = $(id), open = el.hidden;
  closePanels();
  if (open) {
    el.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    if (id === 'grid') { const k = targetSpread(); el.querySelectorAll('.sp').forEach(b => b.classList.toggle('here', +b.dataset.k === k));
      const cur = el.querySelector('.sp.here'); cur && cur.scrollIntoView({ block: 'center' }); }
    if (id === 'toc') { const cur = el.querySelector('.art.here'); cur && cur.scrollIntoView({ block: 'center' }); }
  }
}
function closePanels() {
  for (const id of ['toc', 'grid']) { const el = $(id); if (el.hidden) continue; el.classList.remove('open'); setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, 380); }
}
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closePanels));
$('grid').addEventListener('click', e => { if (e.target.id === 'grid') closePanels(); });
$('bToc').onclick = () => togglePanel('toc');
$('bGrid').onclick = () => togglePanel('grid');
$('bPrev').onclick = () => flip(-1);
$('bNext').onclick = () => flip(1);
$('bZoomIn').onclick = () => setZoom(view.zoomTarget * 1.5);
$('bZoomOut').onclick = () => setZoom(view.zoomTarget / 1.5);
$('bZoomReset').onclick = () => setZoom(1);
$('bFull').onclick = toggleFull;
$('bView').onclick = () => setFullView(!fv.on);
$('bView').setAttribute('aria-pressed', String(fv.on));
$('bLib2').onclick = () => { const b = $('bLib'); if (b) b.click(); };
$('fvHandle').onclick = () => showChrome();
if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) $('bFull').hidden = true;   // iPhone Safari: pages can't go full screen
$('bLook').onclick = e => { e.stopPropagation(); const m = $('lookMenu'); m.hidden = !m.hidden; $('bLook').setAttribute('aria-expanded', String(!m.hidden)); };
$('lookMenu').addEventListener('click', e => { const b = e.target.closest('[data-look]'); if (!b) return; setLook(b.dataset.look); $('lookMenu').hidden = true; $('bLook').setAttribute('aria-expanded', 'false'); });
addEventListener('pointerdown', e => { if (!e.target.closest('#lookMenu,#bLook')) $('lookMenu').hidden = true; });
setLook(look.name);
$('bRead').onclick = () => setGuided(!prefs.guided);
$('bRead').setAttribute('aria-pressed', String(prefs.guided));
$('bSound').onclick = toggleSound;
if ($('bNight')) $('bNight').onclick = () => setNight(!night.on);
function toggleFull() {
  try { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); } catch (e) {}
}
// spread thumbnail strip
const strip = $('strip');
function buildStrip() {
  let h = '';
  for (let k = 0; k <= LAST; k++) {
    const [l, r] = pagesOfSpread(k);
    h += `<button data-k="${k}" role="option" aria-label="${folioText(k).replace(' of ' + N_PAGES, '')}" title="${folioText(k).replace(' of ' + N_PAGES, '')}">${[l, r].filter(Boolean).map(p => `<i style="${thumbStyle(p, 30)}"></i>`).join('')}</button>`;
  }
  strip.innerHTML = h;
  strip.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; setZoom(1); goTo(+b.dataset.k); });
}
let stripAnim = null;
function centerStrip(k) {
  const b = strip.querySelector(`[data-k="${k}"]`); if (!b) return;
  const target = b.offsetLeft + b.offsetWidth / 2 - strip.clientWidth / 2;
  stripAnim = { from: strip.scrollLeft, to: target, t: 0 };
}
function stepStrip(dt) {
  if (!stripAnim) return;
  stripAnim.t = Math.min(1, stripAnim.t + dt / 0.45);
  const e = 1 - Math.pow(1 - stripAnim.t, 3);
  strip.scrollLeft = stripAnim.from + (stripAnim.to - stripAnim.from) * e;
  if (stripAnim.t >= 1) stripAnim = null;
}
strip.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { strip.scrollLeft += e.deltaY; e.preventDefault(); } stripAnim = null; }, { passive: false });
let scrubbing = false;
// idle chrome hiding
let idleT = 0;
function wake() {}   // the toolbar stays visible

// ---------- Sound: synthesized paper rustle ----------
let audio = null, soundOn = false;
soundOn = true; try { soundOn = localStorage.getItem('mag.sound') !== '0'; } catch (e) {}
function toggleSound() {
  soundOn = !soundOn; $('bSound').setAttribute('aria-pressed', soundOn);
  try { localStorage.setItem('mag.sound', soundOn ? '1' : '0'); } catch (e) {}
  if (soundOn) playFlip(0.7);
}
$('bSound').setAttribute('aria-pressed', soundOn);
// soft paper sound: an airy swish that settles with a light flap
let noiseBuf = null;
function playFlip(gain = 1) {
  if (!soundOn || REC) return;
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const sr = audio.sampleRate;
    if (!noiseBuf) { // pinkish noise, generated once
      noiseBuf = audio.createBuffer(1, sr, sr); const d = noiseBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029591; b1 = 0.985 * b1 + w * 0.032534; b2 = 0.95 * b2 + w * 0.048056;
        d[i] = (b0 + b1 + b2 + w * 0.02) * 2.2; }
    }
    const old = look.name === 'antique', crisp = look.name === 'news';
    const t0 = audio.currentTime + 0.005, dur = (old ? 0.5 : crisp ? 0.34 : 0.42) * (0.9 + Math.random() * 0.2);
    const out = audio.createGain(); out.gain.value = 0.32 * gain; out.connect(audio.destination);
    // swish
    const n = audio.createBufferSource(); n.buffer = noiseBuf; n.playbackRate.value = 0.9 + Math.random() * 0.2;
    const lp = audio.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
    lp.frequency.setValueAtTime(900, t0); lp.frequency.linearRampToValueAtTime(crisp ? 5200 : 3200, t0 + dur * 0.35); lp.frequency.exponentialRampToValueAtTime(700, t0 + dur);
    const hp = audio.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 260;
    const g = audio.createGain(); g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.5, t0 + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.18, t0 + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    n.connect(hp).connect(lp).connect(g).connect(out); n.start(t0, Math.random() * 0.4); n.stop(t0 + dur + 0.05);
    if (old) { // brittle rag paper: a few dry crackles through the swish
      for (let i = 0; i < 7; i++) { const c = audio.createBufferSource(); c.buffer = noiseBuf; const bp = audio.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2500 + Math.random() * 3000; bp.Q.value = 2;
        const cg = audio.createGain(); const tc = t0 + Math.random() * dur * 0.9; cg.gain.setValueAtTime(0.0001, tc); cg.gain.exponentialRampToValueAtTime(0.35, tc + 0.003); cg.gain.exponentialRampToValueAtTime(0.0001, tc + 0.03);
        c.connect(bp).connect(cg).connect(out); c.start(tc, Math.random() * 0.8); c.stop(tc + 0.04); }
    }
    // flap as the page lands
    const f = audio.createBufferSource(); f.buffer = noiseBuf;
    const fl = audio.createBiquadFilter(); fl.type = 'bandpass'; fl.frequency.value = 520; fl.Q.value = 0.9;
    const fg = audio.createGain(); const tl = t0 + dur * 0.86;
    fg.gain.setValueAtTime(0.0001, tl); fg.gain.exponentialRampToValueAtTime(0.55, tl + 0.012); fg.gain.exponentialRampToValueAtTime(0.0001, tl + 0.09);
    f.connect(fl).connect(fg).connect(out); f.start(tl, Math.random() * 0.5); f.stop(tl + 0.12);
  } catch (e) {}
}

// ---------- Fake cursor for recordings ----------
const fc = $('cursor');
function moveFake(x, y) { if (REC) { fc.style.left = x + 'px'; fc.style.top = y + 'px'; } }
function fakeCursor(kind, down) { if (!REC) return; if (kind != null) fc.className = kind; if (down != null) fc.classList.toggle('down', down); }
if (REC) { fc.hidden = false; addEventListener('pointermove', e => moveFake(e.clientX, e.clientY), true); addEventListener('pointerdown', () => fakeCursor(null, true), true); addEventListener('pointerup', () => fakeCursor(null, false), true); }

// ---------- Persistence ----------
function saveSpot() { const k = targetSpread(); try { localStorage.setItem('mag.spread.' + MAG.id, String(k)); } catch (e) {} if (window.LIB) LIB.progress(MAG.id, k, LAST); }
function initialSpread() {
  const m = /^#page-(\d+)$/.exec(location.hash);
  if (m) return Math.min(LAST, spreadOfPage(+m[1]));
  if (MAG.openAt != null) return Math.min(LAST, MAG.openAt);   // "continue reading" from the library
  return 0;   // otherwise it opens on the closed front cover
}
addEventListener('hashchange', () => { const m = /^#page-(\d+)$/.exec(location.hash); if (m) { const k = spreadOfPage(+m[1]); if (k !== targetSpread()) goTo(k); } });

// ---------- Boot ----------
if (window.ResizeObserver) new ResizeObserver(() => {
  if (guide.on || view.zoomTarget > 1.001) return;
  const t = MARGIN.top, b = MARGIN.bottom; measureChrome();
  if (t !== MARGIN.top || b !== MARGIN.bottom) { resize(); setZoom(1, null, null, true); }
}).observe(document.getElementById('bottom'));
addEventListener('resize', () => { resize(); if (guide.on) { guide.stops = stopsForSpread(guide.spread); applyStop(guide.stops[Math.min(guide.idx, guide.stops.length - 1)], 0.01); } else setZoom(1, null, null, true); });
resize();
buildToc(); buildGrid(); buildStrip();
const k0 = initialSpread();
for (let s = 0; s < k0; s++) side[s] = 1;
view.offset = bookOffsetTarget();
updateUI(); updateZoomUI();
if (MAG.cover) $('loader').querySelector('.lcover').style.backgroundImage = `url("${MAG.cover}")`;
(async () => {
  await loadThumbs();
  pumpLoads();
  const need = pagesOfSpread(k0).filter(Boolean);
  const t0 = performance.now();
  await new Promise(res => { const chk = () => {
    const ready = need.every(p => tex[p].level >= 2);
    $('loader').querySelector('.lbar i').style.width = Math.min(100, 30 + loadedFlip * 12) + '%';
    if (ready || performance.now() - t0 > 6000) res(); else setTimeout(chk, 50); }; chk(); });
  $('loader').classList.add('gone'); setTimeout(() => $('loader').remove(), 700);
  dirty = true; wake();
  let seen = false; try { seen = localStorage.getItem('mag.hint') === '1'; localStorage.setItem('mag.hint', '1'); } catch (e) {}
  if (!seen || REC) { const h = $('hint'); h.hidden = false; later(() => h.classList.add('show'), 400); later(() => { h.classList.remove('show'); later(() => h.hidden = true, 600); }, 5200); }
  window.__ready = true;
})();
if (REC) {
  // deterministic time for frame-by-frame capture
  window.__advance = ms => { for (const a of document.getAnimations()) { if (a.playState === 'running' || a.__rec) { if (!a.__rec) { a.__rec = true; a.pause(); } a.currentTime = (a.currentTime || 0) + ms; } } const n = Math.max(1, Math.round(ms / (1000 / 60))); for (let i = 0; i < n; i++) update(ms / 1000 / n); render(); };
  window.__state = () => ({ spread: targetSpread(), turns: turns.length, zoom: view.zoom, inflight });
} else requestAnimationFrame(frame);
window.__api = { MAG, flip, goTo, setZoom, togglePanel, closePanels, view, worldToScreen, H2, links: () => LINKS, PAGE_H, settledSpread };
// hooks for read-aloud (readaloud.js)
// While listening the highlight changes nearly every frame. Redrawing the whole page that often keeps the graphics
// chip (and, without one, the processor) busy that the voice needs, so highlight-only changes are drawn at most
// HL_FPS times a second; anything else (a page turn, a zoom) still draws every frame.
const appTestQ = (() => { try { return location.search + '&' + (sessionStorage.getItem('mag.testq') || ''); } catch (e) { return location.search; } })();   // test switches (see index.html)
const HL_FPS = +(/[?&]hlfps=(\d+)/.exec(appTestQ) || [])[1] || 30;
let hlDirty = false, lastHlDraw = 0;
function setHighlight(h) { const was = hl.on; hl.on = !!h; if (h) { hl.bands = h.bands; hl.word = h.word; hl.a = h.a; hl.wa = h.wa; } if (!h || !was) dirty = true; else hlDirty = true; wake(); }
window.__read = { MAG, LAST, guide, view, turns, flip, worldToScreen, pageRectWorld, pagesOfSpread, targetSpread, settledSpread,
  stopsForSpread, applyStop, guideStart, guideStop, regions: () => REGIONS, prefs, setGuided, anyPanel, setHighlight, figsFor, prefetchFigs,
  busy: () => turns.length > 0 || pointer.down, touches: () => ({ n: touchPts.size, pinch: !!pinch, down: pointer.down }) };
{ const s = document.createElement('script'); s.src = 'readaloud.js'; document.body.appendChild(s); }
}
