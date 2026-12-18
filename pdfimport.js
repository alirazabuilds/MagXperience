// Turns a PDF magazine into reader pages, in the browser.
// Renders every page to an image (1600 px tall), builds the thumbnail sheet, finds the
// reading columns for guided reading, and reads the contents list and page numbers.
import { textLines, textBlocks, bodySize, columns } from './regionsx.js';

// pdf.js comes from the npm CDN (the page may load scripts from there); a local copy is used when testing on localhost.
const CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/';
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const LIB_URL = local ? new URL('./pdfjs/pdf.min.mjs', import.meta.url).href : CDN + 'build/pdf.min.mjs';
const WORKER_URL = local ? new URL('./pdfjs/pdf.worker.min.mjs', import.meta.url).href : CDN + 'build/pdf.worker.min.mjs';
const base = local ? new URL('./pdfjs/', import.meta.url).href : CDN;
const pdfjs = await import(LIB_URL);
// Run the PDF engine in a worker made from a blob (allowed here); if that can't start, run it on the page.
const moduleWorker = src => new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), { type: 'module' });
const workerOk = await new Promise(res => {
  let w; const done = v => { clearTimeout(t); try { w && w.terminate(); } catch (e) {} res(v); };
  const t = setTimeout(() => done(false), 8000);
  try { w = moduleWorker(`import(${JSON.stringify(WORKER_URL)}).then(() => postMessage(1), () => postMessage(0));`); w.onmessage = e => done(e.data === 1); w.onerror = () => done(false); }
  catch (e) { done(false); }
});
if (workerOk && !/[?&]pdfmain\b/.test(location.search)) pdfjs.GlobalWorkerOptions.workerPort = moduleWorker(`import ${JSON.stringify(WORKER_URL)};`);
else { await import(WORKER_URL); pdfjs.GlobalWorkerOptions.workerSrc = WORKER_URL; }
const DOC_OPTS = { wasmUrl: base + 'wasm/', cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', iccUrl: base + 'iccs/', isEvalSupported: false, verbosity: 0 };

export async function openPdf(data) { const task = pdfjs.getDocument({ ...DOC_OPTS, data }); const doc = await task.promise; doc.__task = task; return doc; }
const closePdf = d => { try { return (d.__task || d).destroy(); } catch (e) {} };

export const FLIP_H = 1600, TH_W = 160, TH_COLS = 16;

function canvasBlob(c, q = 0.86) {
  return new Promise(res => c.toBlob(b => {
    if (b && b.type === 'image/webp') return res(b);
    c.toBlob(j => res(j), 'image/jpeg', 0.9);       // browsers without a WebP encoder
  }, 'image/webp', q));
}

// Render a reader page (a whole PDF page, or one half of a two-page landscape spread).
export async function renderVPage(page, half, height) {
  const vp1 = page.getViewport({ scale: 1 });
  const pw = half == null ? vp1.width : vp1.width / 2;
  const scale = height / vp1.height;
  const W = Math.round(pw * scale), H = Math.round(height);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const cx = c.getContext('2d', { alpha: false });
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, H);
  const vp = page.getViewport({ scale, offsetX: half === 1 ? -W : 0 });
  await page.render({ canvasContext: cx, canvas: c, viewport: vp, background: '#fff' }).promise;
  return c;
}

function cleanTitle(t) {
  if (!t) return '';
  t = String(t).replace(/\s+/g, ' ').trim();
  if (t.length < 3 || /\.(indd|pdf|qxd|qxp|docx?|pub)$/i.test(t) || /^(untitled|microsoft|document\d*|layout \d+)/i.test(t) || /^[\w-]+_\d+/.test(t)) return '';
  return t.slice(0, 120);
}
export function titleFromName(name) {
  return String(name || 'Magazine').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Magazine';
}

// Main entry. onStep({phase, done, total, cover}) reports progress; onPage(i, blob) gets each page image
// as soon as it exists (so uploads can run while rendering continues). signal aborts.
export async function convert(file, { onStep, onPage, onThumbs, signal } = {}) {
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await openPdf(data.slice());
  const N = pdf.numPages;
  // Plan reader pages: landscape pages are two-page spreads and become two pages.
  const vpages = [];
  let aspect = 0;
  for (let i = 1; i <= N; i++) {
    const pg = await pdf.getPage(i); const v = pg.getViewport({ scale: 1 });
    if (v.width > v.height * 1.15) { vpages.push([i, 0], [i, 1]); if (!aspect) aspect = v.height / (v.width / 2); }
    else { vpages.push([i, null]); if (!aspect) aspect = v.height / v.width; }
    if (i === 1) var wpt = v.width > v.height * 1.15 ? v.width / 2 : v.width;
  }
  let n = vpages.length, blank = false;
  if (n % 2) { vpages.push(null); n++; blank = true; }   // a blank inside back cover keeps spreads even
  const thH = Math.round(TH_W * aspect), rows = Math.ceil(n / TH_COLS);
  const sheet = document.createElement('canvas'); sheet.width = TH_COLS * TH_W; sheet.height = rows * thH;
  const sx = sheet.getContext('2d'); sx.fillStyle = '#f3f1ec'; sx.fillRect(0, 0, sheet.width, sheet.height);
  const lines = [];   // per reader page: text lines + page size in points
  const flipW = Math.round(FLIP_H / aspect);
  for (let k = 0; k < n; k++) {
    if (signal && signal.aborted) throw new DOMException('Import cancelled', 'AbortError');
    const vpg = vpages[k];
    let c;
    if (!vpg) { c = document.createElement('canvas'); c.width = flipW; c.height = FLIP_H; const x = c.getContext('2d'); x.fillStyle = '#f6f4ef'; x.fillRect(0, 0, flipW, FLIP_H); lines.push(null); }
    else {
      const [pi, half] = vpg; const pg = await pdf.getPage(pi);
      c = await renderVPage(pg, half, FLIP_H);
      try {
        const v = pg.getViewport({ scale: 1 }); const tc = await pg.getTextContent();
        let L = textLines(tc.items, v.transform), W = v.width;
        if (half != null) { W = v.width / 2; L = L.filter(l => half ? l.x0 >= W - 2 : l.x1 <= W + 2).map(l => half ? { ...l, x0: l.x0 - W, x1: l.x1 - W } : l); }
        lines.push([L, W, v.height]);
      } catch (e) { lines.push(null); }
      pg.cleanup();
    }
    sx.drawImage(c, (k % TH_COLS) * TH_W, Math.floor(k / TH_COLS) * thH, TH_W, thH);
    const blob = await canvasBlob(c);
    c.width = c.height = 0;
    if (onPage) await onPage(k, blob);
    if (onStep) onStep({ phase: 'render', done: k + 1, total: n, cover: k === 0 ? blob : null });
  }
  const thumbs = await canvasBlob(sheet, 0.82);
  if (onThumbs) await onThumbs(thumbs);
  // Guided-reading columns
  const all = []; for (const x of lines) if (x) all.push(...x[0]);
  const body = bodySize(all), regions = {};
  lines.forEach((x, k) => { if (!x) return; const c = columns(textBlocks(x[0]), x[1], x[2], body); if (c.length) regions[k + 1] = c; });
  // Page numbers as printed, and the contents list from the PDF's bookmarks
  let labels = null;
  try { const pl = await pdf.getPageLabels(); if (pl && vpages.every(v => !v || v[1] == null)) labels = vpages.map(v => v ? (pl[v[0] - 1] || '') : ''); } catch (e) {}
  const firstVPage = new Map(); vpages.forEach((v, k) => { if (v && !firstVPage.has(v[0])) firstVPage.set(v[0], k + 1); });
  const toc = [];
  try {
    const outline = await pdf.getOutline();
    const pageOf = async it => {
      try { let d = it.dest; if (typeof d === 'string') d = await pdf.getDestination(d); if (!Array.isArray(d)) return null;
        const idx = typeof d[0] === 'number' ? d[0] : await pdf.getPageIndex(d[0]); return firstVPage.get(idx + 1) || null; } catch (e) { return null; }
    };
    if (outline && outline.length) {
      let loose = [];
      for (const it of outline.slice(0, 200)) {
        const p = await pageOf(it), kids = [];
        for (const ch of (it.items || []).slice(0, 100)) { const q = await pageOf(ch); if (q) kids.push([q, cleanTitle(ch.title) || 'Untitled', '']); }
        if (kids.length) { if (loose.length) { toc.push(['', loose]); loose = []; } toc.push([cleanTitle(it.title) || '', p && !kids.some(k => k[0] === p) ? [[p, cleanTitle(it.title) || 'Start', ''], ...kids] : kids]); }
        else if (p) loose.push([p, cleanTitle(it.title) || 'Untitled', '']);
      }
      if (loose.length) toc.push(['', loose]);
    }
  } catch (e) {}
  let title = '';
  try { const md = await pdf.getMetadata(); title = cleanTitle(md.metadata && md.metadata.get && md.metadata.get('dc:title')) || cleanTitle(md.info && md.info.Title); } catch (e) {}
  const map = vpages.map(v => v ? [v[0], v[1]] : null);
  await closePdf(pdf);
  return { n, h: aspect, wpt: wpt || 585, blank, title: title || titleFromName(file.name), thumbs: { cols: TH_COLS, w: TH_W, h: thH }, thumbsBlob: thumbs, regions, labels, toc, map };
}

// Sharp pages for zoom, straight from the stored PDF.
let zoomDoc = null, zoomKey = null;
export async function renderZoom(getData, key, vpg, height) {
  if (zoomKey !== key) { if (zoomDoc) zoomDoc.then(closePdf, () => {}); zoomKey = key; zoomDoc = getData().then(d => openPdf(d)); }
  const pdf = await zoomDoc; const pg = await pdf.getPage(vpg[0]);
  const c = await renderVPage(pg, vpg[1], height); pg.cleanup();
  return c;
}
