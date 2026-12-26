#!/usr/bin/env node
// Walks MagXperience like a reader would, in a real (headless) Chromium, and writes proof:
// screenshots, a video of each viewport, and report.md / report.json with pass/fail per check.
//
//   node journeys.cjs [--url http://localhost:8090/] [--only import,turns,guided,contents,listen,shelves,phone,fullview]
//                     [--out test-output/<stamp>] [--keep-library] [--headed]
//
// Needs: the app served on --url (scripts/serve.sh) and test PDFs in test-pdfs/ (scripts/setup.sh).
// Exit code 0 only when every check passed.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = execFileSync('git', ['-C', __dirname, 'rev-parse', '--show-toplevel']).toString().trim();
// Playwright: a global install if there is one, else the copy setup.sh puts in .tools/
const { chromium, devices } = (() => {
  try { return require('playwright'); } catch (e) {}
  try { return require(path.join(ROOT, '.tools', 'node_modules', 'playwright')); } catch (e) {}
  console.error('Playwright not found. Run .claude/skills/run-magxperience/scripts/setup.sh first.'); process.exit(2);
})();
const args = process.argv.slice(2);
const arg_synth = args.includes('--synthetic');
const arg = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const URL0 = String(arg('url', 'http://localhost:8090/'));
const ALL = ['import', 'turns', 'guided', 'contents', 'listen', 'shelves', 'phone', 'fullview'];
const ONLY = arg('only') ? String(arg('only')).split(',') : ALL;
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = path.resolve(ROOT, String(arg('out', `test-output/${STAMP}`)));
const PROFILE = path.join(ROOT, 'test-output', '.profile');   // shared by the laptop and phone runs, so the library carries over
const PDFS = path.join(ROOT, 'test-pdfs');
fs.mkdirSync(OUT, { recursive: true });

const results = []; let shotN = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
function note(name, detail = '') { results.push({ name, ok: true, note: true, detail: String(detail) }); log('NOTE', name, detail); }
function check(name, ok, detail = '') { results.push({ name, ok: !!ok, detail: String(detail) }); log(ok ? 'PASS' : 'FAIL', name, detail); return !!ok; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(page, fn, arg, timeout = 30000, every = 250) {
  const t0 = Date.now();
  for (;;) { try { const v = await page.evaluate(fn, arg); if (v) return v; } catch (e) { /* page may be reloading */ } if (Date.now() - t0 > timeout) return null; await sleep(every); }
}
async function shot(page, name) { const f = path.join(OUT, `${String(++shotN).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: f }); return f; }

// "Are the pages black / blank?" — decodes the screenshot in a scratch page and measures only the
// visible page interiors (not the desk or toolbar, which would hide a black page behind a light desk).
let probe;
async function pixelStats(file, rects, vw) {
  const b64 = fs.readFileSync(file).toString('base64');
  return probe.evaluate(async ([src, rects, vw]) => {
    const img = new Image(); img.src = src; await img.decode();
    const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const sc = img.width / vw, out = [];
    for (const r of rects) {
      const x = Math.max(0, Math.round(r.x * sc)), y = Math.max(0, Math.round(r.y * sc));
      const w = Math.min(img.width - x, Math.round(r.w * sc)), h = Math.min(img.height - y, Math.round(r.h * sc));
      if (w < 4 || h < 4) continue;
      const d = g.getImageData(x, y, w, h).data; let sum = 0, sum2 = 0, n = 0;
      for (let i = 0; i < d.length; i += 4 * 37) { const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += l; sum2 += l * l; n++; }
      const mean = sum / n; out.push({ mean: Math.round(mean), sd: Math.round(Math.sqrt(Math.max(0, sum2 / n - mean * mean))) });
    }
    return out;
  }, ['data:image/png;base64,' + b64, rects, vw]);
}
// screen rectangles of the pages showing now, inset 8% so edges and shadows don't count
const pageRects = page => page.evaluate(() => {
  const R = window.__read, k = R.settledSpread ? R.settledSpread() : R.targetSpread(), [l, r] = R.pagesOfSpread(k), out = [];
  for (const [side, on] of [[-1, l > 0], [1, r > 0]]) {
    if (!on) continue;
    const rc = R.pageRectWorld(side, [0, 0, 1, 1]), a = R.worldToScreen(rc.x0, rc.y0), b = R.worldToScreen(rc.x1, rc.y1);
    const x0 = Math.max(0, Math.min(a.x, b.x)), x1 = Math.min(innerWidth, Math.max(a.x, b.x)), y0 = Math.max(0, Math.min(a.y, b.y)), y1 = Math.min(innerHeight, Math.max(a.y, b.y));
    const ix = (x1 - x0) * 0.08, iy = (y1 - y0) * 0.08;
    out.push({ side, x: x0 + ix, y: y0 + iy, w: x1 - x0 - 2 * ix, h: y1 - y0 - 2 * iy });
  }
  return { rects: out, vw: innerWidth };
});
async function notBlank(page, name, label) {
  const f = await shot(page, name);
  const { rects, vw } = await pageRects(page);
  if (!rects.length) return check(`${label}: pages are drawn (not black/blank)`, false, 'no page on screen');
  const st = await pixelStats(f, rects, vw);
  // a real page is light paper (mean well above black) or has visible detail (text, photos); a black or empty
  // canvas is dark and flat. Every visible page must pass.
  const ok = st.length === rects.length && st.every(s => s.mean > 40 && (s.sd > 6 || s.mean > 120));
  return check(`${label}: pages are drawn (not black/blank)`, ok, st.map((s, i) => `${rects[i].side < 0 ? 'left' : 'right'} page luma ${s.mean} ±${s.sd}`).join(', '));
}

const lib = page => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('mag.lib.v1')) || {}; } catch (e) { return {}; } });
async function idsByKind(page) {
  const c = await lib(page); const out = { magazine: [], book: [], paper: [] };
  for (const m of Object.values(c.mags || {})) (out[m.kind || 'magazine'] || out.magazine).push({ id: m.id, title: m.title, n: m.n });
  return out;
}
async function openMag(page, id) {
  await page.goto(URL0 + '?mag=' + encodeURIComponent(id), { waitUntil: 'domcontentloaded' });
  return waitFor(page, () => window.__ready === true && !!window.__read, null, 60000);
}
const spread = page => page.evaluate(() => window.__read.targetSpread());
const settled = page => waitFor(page, () => window.__read.turns.length === 0, null, 20000, 100);
// back to the cover (Home riffles through the sheets, which takes a while on slow software rendering)
const goHome = async page => { await page.keyboard.press('Home'); await waitFor(page, () => window.__read.turns.length === 0 && window.__read.targetSpread() === 0, null, 30000, 100); await sleep(300); };

async function newContext(opts) {
  return chromium.launchPersistentContext(PROFILE, {
    headless: !arg('headed'),
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    recordVideo: { dir: OUT, size: opts.viewport },
    ...opts,
  });
}
function watchConsole(page, tag) {
  const errs = [];
  page.on('pageerror', e => errs.push(`[${tag}] ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|fonts\.g|Failed to load resource/.test(m.text())) errs.push(`[${tag}] ${m.text()}`); });
  return errs;
}

(async () => {
  if (!arg('keep-library') && ONLY.includes('import')) fs.rmSync(PROFILE, { recursive: true, force: true });
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  probe = await browser.newPage();

  // ---------------- laptop ----------------
  const ctx = await newContext({ viewport: { width: 1440, height: 900 } });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errLaptop = watchConsole(page, 'laptop');
  try {
    await page.goto(URL0, { waitUntil: 'domcontentloaded' });
    // the test profile is reused between runs: a run cut short while the voice was loading must not count as a
    // crash of the voice in the next run (the app then waits for a second press of Listen)
    await page.evaluate(() => { for (const k of ['mag.ttsLoad', 'mag.ttsCrashes', 'mag.ttsSafe']) localStorage.removeItem(k); });

    if (ONLY.includes('import')) {
      log('— import: magazine, book and papers through the shelf’s file picker');
      await waitFor(page, () => !!document.getElementById('libFile'), null, 20000);
      await page.click('#lib [data-k="magazine"]').catch(() => {});
      // the real documents (the owner's magazine and book, and Attention Is All You Need) unless --synthetic
      const REAL = path.join(PDFS, 'real');
      const pick = pre => (fs.existsSync(REAL) ? fs.readdirSync(REAL) : []).filter(f => f.startsWith(pre) && f.endsWith('.pdf')).map(f => path.join(REAL, f))[0];
      const real = [pick('magazine-'), pick('book-'), pick('paper-')];
      let files;
      if (!arg('synthetic') && real.every(Boolean)) files = real;
      else {
        if (!arg('synthetic')) check('Import: the real magazine, book and paper are in test-pdfs/real/', false, `missing: ${['magazine', 'book', 'paper'].filter((_, i) => !real[i]).join(', ')} — run setup.sh; ask the repo owner for the PDFs if they are not in the project folder`);
        files = ['test-magazine.pdf', 'test-book.pdf', 'arxiv-1706.03762.pdf', 'arxiv-1512.03385.pdf'].map(f => path.join(PDFS, f)).filter(f => fs.existsSync(f));
      }
      log('  importing', files.map(f => path.basename(f)).join(', '));
      const before = new Set(Object.keys((await lib(page)).mags || {}));   // with --keep-library, judge only what this run adds
      await page.setInputFiles('#libFile', files);
      await sleep(1500); await shot(page, 'import-queued');
      const t0 = Date.now();
      await waitFor(page, () => !!document.querySelector('#lib [data-job]'), null, 10000, 200);   // the job cards appear
      const done = await waitFor(page, ([n, old]) => { const c = JSON.parse(localStorage.getItem('mag.lib.v1') || '{}'); const added = Object.keys(c.mags || {}).filter(id => !old.includes(id)).length; return added >= n && !document.querySelector('#lib [data-job]'); }, [files.length, [...before]], 6 * 60000, 1000);
      check('Import: every PDF converts and lands in the library', done, `${files.length} files in ${Math.round((Date.now() - t0) / 1000)} s`);
      const all = await idsByKind(page), k = {};
      for (const kind in all) k[kind] = all[kind].filter(m => !before.has(m.id));
      check('Import: magazine goes on the Magazines shelf', k.magazine.length >= 1, JSON.stringify(k.magazine.map(m => `${m.title} (${m.n} p)`)));
      check('Import: long PDF goes on the Books shelf', k.book.length >= 1, JSON.stringify(k.book.map(m => `${m.title} (${m.n} p)`)));
      check('Import: paper goes on the Papers shelf', k.paper.length >= files.length - 2, JSON.stringify(k.paper.map(m => m.title)));
      await shot(page, 'import-done');
    }

    const kinds = await idsByKind(page);
    const MAGRE = arg('synthetic') ? /paperworks|test-magazine/i : /scientific|american|magazine-/i;
    const magId = (kinds.magazine.find(m => MAGRE.test(m.title || '')) || kinds.magazine[0] || {}).id;
    if (!magId) throw new Error('No test magazine in the library. Run with the import journey first (drop --keep-library).');

    if (ONLY.some(j => ['turns', 'guided', 'contents', 'listen'].includes(j))) {
      check('Open: magazine opens from the shelf', await openMag(page, magId));
      await goHome(page); await sleep(500); await notBlank(page, 'magazine-cover', 'Laptop magazine cover');
    }

    if (ONLY.includes('turns')) {
      log('— page turns: keys, toolbar, dragging a corner');
      // frame rate during a turn: page physics must hold up on slow machines too (low-power laptops, phones in Low Power Mode run at 30 fps)
      const fr = await page.evaluate(() => new Promise(res => { const ts = []; window.__api.flip(1); const f = t => { ts.push(t); if (ts.length < 25) requestAnimationFrame(f); else { const d = ts.slice(1).map((x, i) => x - ts[i]); res(Math.round(1000 / (d.reduce((a, b) => a + b) / d.length))); } }; requestAnimationFrame(f); }));
      await settled(page); await goHome(page);
      note('Turns: frame rate while a page turns', `${fr} fps on this machine (software WebGL here; a laptop GPU gives 60+). Dragging must also work at 20–30 fps.`);
      const s0 = await spread(page);
      await page.keyboard.press('ArrowRight'); await sleep(250); await shot(page, 'turn-mid-flight'); await settled(page);
      const s1 = await spread(page);
      check('Turns: → turns to the next spread', s1 === s0 + 1, `${s0} → ${s1}`);
      await sleep(400); await notBlank(page, 'turn-spread-1', 'Opening spread (photo across the gutter)');
      await page.click('#bNext'); await settled(page);
      check('Turns: toolbar › button turns', (await spread(page)) === s1 + 1);
      // drag the right page's bottom corner across to the left, like a real page
      const r = await page.evaluate(() => { const R = window.__read; const rc = R.pageRectWorld(1, [0, 0, 1, 1]); const a = R.worldToScreen(rc.x1 - 0.015, rc.y1 + 0.015); return { x: a.x, y: a.y, w: innerWidth }; }).catch(() => null);
      const before = await spread(page);
      if (r) {
        await page.mouse.move(r.x - 3, r.y - 3); await page.mouse.down();
        // a hand-paced drag (~1.2 s), then a short hold before letting go: the software-rendered
        // WebGL in a container draws slower than a laptop, and a too-quick flick can be read as a let-go near the corner
        for (let i = 1; i <= 40; i++) { await page.mouse.move(r.x - (r.x - r.w * 0.12) * i / 40, r.y - 60 * Math.sin(Math.PI * i / 40)); if (i === 20) await shot(page, 'turn-drag-corner'); await sleep(30); }
        await sleep(300); await page.mouse.up(); await settled(page);
      }
      check('Turns: dragging the corner turns the page', (await spread(page)) === before + 1, r ? `${before} → ${await spread(page)}` : 'could not find the corner');
      const now = await spread(page);
      await page.keyboard.press('ArrowLeft'); await settled(page);
      check('Turns: ← goes back', (await spread(page)) === now - 1, `${now} → ${await spread(page)}`);
      await page.keyboard.press('Home'); await settled(page);
    }

    if (ONLY.includes('guided')) {
      log('— guided reading: Space walks the columns');
      await page.keyboard.press('ArrowRight'); await settled(page); await sleep(300);
      const z0 = await page.evaluate(() => window.__read.view.zoom);
      await page.keyboard.press('Space'); await sleep(1400);
      const g1 = await page.evaluate(() => ({ idx: window.__read.guide.idx, zoom: window.__read.view.zoom }));
      check('Guided: Space zooms into the first column', g1.zoom > z0 * 1.3 && g1.idx >= 0, `zoom ${z0.toFixed(2)} → ${g1.zoom.toFixed(2)}, column ${g1.idx}`);
      await shot(page, 'guided-column-1');
      await page.keyboard.press('Space'); await sleep(1400);
      const g2 = await page.evaluate(() => window.__read.guide.idx);
      check('Guided: Space again moves to the next column', g2 > g1.idx, `column ${g1.idx} → ${g2}`);
      await shot(page, 'guided-column-2');
      await page.keyboard.press('Escape'); await sleep(1200);
      check('Guided: Esc returns to the whole spread', (await page.evaluate(() => window.__read.view.zoom)) < g1.zoom * 0.8);
    }

    if (ONLY.includes('contents')) {
      log('— contents and all pages');
      await goHome(page);   // start from the cover, so the jump below always lands somewhere new
      await page.keyboard.press('c'); await sleep(700);
      const n = await page.$$eval('#tocList button, #tocList a, #tocList [data-p]', els => els.length).catch(() => 0);
      check('Contents: C opens the list with entries from the bookmarks', n >= 4, `${n} entries`);
      await shot(page, 'contents');
      const s0 = await spread(page);
      const items = await page.$$('#tocList button, #tocList a, #tocList [data-p]');
      if (items.length) { await items[Math.min(items.length - 1, 3)].click(); await sleep(1500); await settled(page); }
      check('Contents: picking an entry jumps there', (await spread(page)) !== s0, `${s0} → ${await spread(page)}`);
      await page.keyboard.press('Escape'); await page.keyboard.press('g'); await sleep(800); await shot(page, 'all-pages');
      check('All pages: G shows the page grid', await page.$eval('#grid', e => !e.hidden).catch(() => false));
      await page.keyboard.press('Escape'); await sleep(500);
    }

    if (ONLY.includes('listen')) {
      log('— listen: read aloud, then switch voice mid-sentence (first run loads the 113 MB voice from voice/)');
      await goHome(page); await page.keyboard.press('ArrowRight'); await settled(page);
      await page.keyboard.press('a'); await sleep(1500); await shot(page, 'listen-starting');
      const t0 = Date.now();
      const playing = await waitFor(page, () => { const s = window.READ && window.READ.state(); return s && s.playing && s.word != null && s.voice ? s : null; }, null, 5 * 60000, 500);
      check('Listen: the voice starts reading', playing, playing ? `${Math.round((Date.now() - t0) / 1000)} s to first word, voice ${playing.voice}, engine ${playing.engine}/${playing.device}` : 'no audio within 5 min');
      if (playing) {
        await sleep(2500); await shot(page, 'listen-highlight');
        const a = await page.evaluate(() => window.READ.state());
        check('Listen: words advance while it plays', a.idx > playing.idx || a.word !== playing.word, `sentence ${playing.idx} word ${playing.word} → sentence ${a.idx} word ${a.word}`);
        check('Listen: player sits in the bottom toolbar', await page.$eval('#listenBar', e => !e.hidden && e.closest('#bottom') && e.getBoundingClientRect().width > 40 && e.getBoundingClientRect().bottom <= innerHeight + 1));
        // switch voice
        await page.click('#laVoiceBtn'); await sleep(300); await shot(page, 'listen-voice-menu');
        const from = await page.evaluate(() => window.READ.state());
        const to = from.voice === 'bm_george' ? 'af_bella' : 'bm_george';   // the last voice picked is remembered, so pick a different one
        await page.click(`#laVoiceList [data-v="${to}"]`);
        const t1 = Date.now();
        const sw = await waitFor(page, v => { const s = window.READ.state(); return s.playing && s.voice === v ? s : null; }, to, 60000, 100);
        const secs = (Date.now() - t1) / 1000;
        check(`Listen: switching voice (${from.voice} → ${to}) changes the voice`, sw, sw ? `${secs.toFixed(1)} s until the new voice is heard` : 'still the old voice after 60 s');
        // speed depends on the machine (WebGPU laptop vs CPU-only container), so it's measured, not judged
        if (sw) note('Listen: time from picking a voice to hearing it', `${secs.toFixed(1)} s on this machine (voice engine: ${sw.device}, ${require('os').cpus().length} CPU cores). Compare with the time to the first word above.`);
        if (sw) {
          check('Listen: switching voice carries on from the same place (no restart)', sw.idx >= from.idx && sw.idx <= from.idx + 1, `sentence ${from.idx} → ${sw.idx}`);
          // no sentence in the old voice after the switch
          await sleep(4000);
          const later = await page.evaluate(() => window.READ.state());
          check('Listen: no stray sentence in the old voice after switching', later.voice === to, `voice now ${later.voice}`);
        }
        await page.keyboard.press('Escape'); await sleep(300);   // first Esc closes the voice menu (it stays open on purpose so voices can be tried in a row)
        check('Listen: Esc closes the voice menu first', await page.$eval('#laVoices', e => e.hidden));
        await page.keyboard.press('Escape'); await sleep(800);
        check('Listen: Esc stops and the normal toolbar comes back', await page.evaluate(() => !window.READ.state().on && !document.body.classList.contains('listening') && (() => { const b = document.getElementById('bToc'); return b && b.getBoundingClientRect().width > 20; })()));
      }
    }

    if (ONLY.includes('shelves')) {
      log('— library shelves: book, paper, finished');
      const k = await idsByKind(page);
      if (k.book[0]) {
        check('Shelves: book opens', await openMag(page, k.book[0].id)); await sleep(800);
        await notBlank(page, 'book-open', 'Book');
        check('Shelves: book has its chapters as contents', await page.evaluate(() => (window.__read.MAG.toc || []).flatMap(s => s[1] || []).length >= 10));
      }
      if (k.paper[0]) {
        check('Shelves: paper opens', await openMag(page, k.paper[0].id)); await sleep(800);
        await page.keyboard.press('c'); await sleep(700); await shot(page, 'paper-outline');
        check('Shelves: paper outline lists numbered sections and Figures and tables', await page.evaluate(() => /Figures and tables/i.test(document.getElementById('tocList').textContent) && /\b1\b/.test(document.getElementById('tocList').textContent)));
        await page.keyboard.press('Escape');
      }
      await openMag(page, magId);
      await page.keyboard.press('End'); await settled(page); await sleep(2000);
      await page.keyboard.press('l'); await sleep(900);
      await page.click('#lib [data-k="magazine"]'); await page.click('#lib [data-f="finished"]'); await sleep(500);
      await shot(page, 'library-finished');
      check('Shelves: reaching the back cover marks the magazine finished', await page.$$eval('#lib .lcard[data-id]', (els, id) => els.some(e => e.dataset.id === id), magId));
      await page.click('#lib [data-f="all"]'); await sleep(300); await shot(page, 'library-all');
      await page.keyboard.press('Escape');
    }
  } catch (e) { check('Laptop journeys ran to the end', false, e.stack.split('\n').slice(0, 3).join(' | ')); }
  const lapVid = page.video(); await page.close(); await ctx.close();
  try { fs.renameSync(await lapVid.path(), path.join(OUT, 'laptop.webm')); } catch (e) { log('video:', e.message); }

  // ---------------- iPhone ----------------
  if (ONLY.includes('phone')) {
    log('— iPhone (touch, phone-sized screen): open, swipe, toolbar fits');
    const dev = devices['iPhone 15'] || devices['iPhone 13'];
    const pctx = await newContext({ ...dev, viewport: dev.viewport, recordVideo: { dir: OUT, size: dev.viewport } });
    const p = pctx.pages()[0] || await pctx.newPage();
    const errPhone = watchConsole(p, 'iphone');
    try {
      const k = await (async () => { await p.goto(URL0, { waitUntil: 'domcontentloaded' }); await sleep(1500); return idsByKind(p); })();
      const id = (k.magazine.find(m => (arg('synthetic') ? /paperworks|test-magazine/i : /scientific|american|magazine-/i).test(m.title || '')) || k.magazine[0] || {}).id;
      check('iPhone: library loads with the magazine', !!id);
      await shot(p, 'iphone-library');
      check('iPhone: magazine opens', id && await openMag(p, id)); await sleep(1200);
      await notBlank(p, 'iphone-cover', 'iPhone cover');
      // the page must not scroll sideways, the toolbar must sit inside the screen, and nothing may be
      // hidden inside the toolbar itself (a toolbar that scrolls sideways still hides buttons)
      const fits = await p.evaluate(() => { const b = document.querySelector('#bottom .bar'), r = b.getBoundingClientRect();
        const off = [...b.querySelectorAll('button, .folio')].filter(e => e.offsetParent && !e.hidden).filter(e => { const q = e.getBoundingClientRect(); return q.width && (q.left < r.left - 1 || q.right > r.right + 1); }).map(e => e.id || e.className);
        const vis = [...b.querySelectorAll('.tool, .folio')].filter(e => e.offsetParent && !e.closest('#listenBar')).map(e => [e.id || e.className, e.getBoundingClientRect()]).filter(([, q]) => q.width > 0);
        const overlap = []; for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) { const [a, p] = vis[i], [c, q] = vis[j]; if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 2 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 2) overlap.push(a + '/' + c); }
        return { page: document.scrollingElement.scrollWidth, screen: innerWidth, barLeft: Math.round(r.left), barRight: Math.round(r.right), barOverflow: b.scrollWidth - b.clientWidth, clipped: off, overlap }; });
      check('iPhone: nothing spills off the side of the screen, no buttons overlap', fits.page <= fits.screen + 1 && fits.barLeft >= 0 && fits.barRight <= fits.screen + 1 && fits.barOverflow <= 1 && !fits.clipped.length && !fits.overlap.length, JSON.stringify(fits));
      // the reading-look menu opens above the toolbar and must be fully visible and tappable
      await p.tap('#bLook'); await sleep(400);
      const lm = await p.evaluate(() => { const m = document.getElementById('lookMenu'); if (!m || m.hidden) return { open: false }; const r = m.getBoundingClientRect(); const b = m.querySelector('[data-look]').getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { open: true, top: Math.round(r.top), h: Math.round(r.height), tappable: !!(hit && m.contains(hit)) }; });
      await shot(p, 'iphone-look-menu');
      check('iPhone: the reading-look menu opens fully visible and tappable', lm.open && lm.top >= 0 && lm.h > 100 && lm.tappable, JSON.stringify(lm));
      await p.tap('#bLook').catch(() => {}); await sleep(300);
      const s0 = await spread(p);
      const cdp = await pctx.newCDPSession(p);
      const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      const W = dev.viewport.width, H = dev.viewport.height;
      // thumb on the right edge of the page, swiped toward the left
      const g = await p.evaluate(() => { const R = window.__read; const rc = R.pageRectWorld(1, [0, 0, 1, 1]); const a = R.worldToScreen(rc.x1 - 0.06, (rc.y0 + rc.y1) / 2); return a; });
      await touch('touchStart', g.x, g.y);
      for (let i = 1; i <= 12; i++) { await touch('touchMove', g.x - W * 0.6 * i / 12, g.y); await sleep(16); }
      await touch('touchEnd'); await settled(p); await sleep(600);
      check('iPhone: swiping left turns the page', (await spread(p)) > s0, `${s0} → ${await spread(p)}`);
      await notBlank(p, 'iphone-after-swipe', 'iPhone after a swipe');
      await p.setViewportSize({ width: dev.viewport.height, height: dev.viewport.width }); await sleep(1200);
      await notBlank(p, 'iphone-landscape', 'iPhone landscape');
    } catch (e) { check('iPhone journeys ran to the end', false, e.stack.split('\n').slice(0, 3).join(' | ')); }
    const phVid = p.video(); await p.close(); await pctx.close();
    try { fs.renameSync(await phVid.path(), path.join(OUT, 'iphone.webm')); } catch (e) { log('video:', e.message); }
    errLaptop.push(...errPhone);
  }

  // ---------------- full-height view (V): pages fill the screen, the toolbar tucks away ----------------
  if (ONLY.includes('fullview')) {
    log('— full-height view (V): a mouse laptop, the installed app, a touch laptop, a tablet both ways round, a phone on its side');
    const screens = [
      { tag: 'laptop-mouse', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
      { tag: 'installed-app', viewport: { width: 1536, height: 1000 }, deviceScaleFactor: 1.25, hasTouch: true },
      { tag: 'touch-laptop', viewport: { width: 1536, height: 864 }, hasTouch: true, deviceScaleFactor: 1 },
      { tag: 'tablet-landscape', viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
      { tag: 'tablet-portrait', viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
      { tag: 'phone-landscape', viewport: { width: 852, height: 393 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 },
    ];
    for (const sc of screens) {
      const { tag, ...opts } = sc;
      const touchy = !!sc.hasTouch;
      const fctx = await newContext({ ...opts, recordVideo: { dir: OUT, size: sc.viewport } });
      const p = fctx.pages()[0] || await fctx.newPage();
      const errs = watchConsole(p, tag);
      const L = s => `Full view, ${tag.replace('-', ' ')}: ${s}`;
      try {
        await p.goto(URL0, { waitUntil: 'domcontentloaded' }); await sleep(1200);
        await p.evaluate(() => localStorage.setItem('mag.fullview', '0'));
        const k = await idsByKind(p);
        const id = (k.magazine.find(m => (arg_synth ? /paperworks|test-magazine/i : /scientific|american|magazine-/i).test(m.title || '')) || k.magazine[0] || {}).id;
        if (!id || !await openMag(p, id)) throw new Error('magazine did not open');
        await goHome(p); await p.keyboard.press('ArrowRight'); await settled(p); await sleep(500);
        const geo = () => p.evaluate(() => {
          const R = window.__read, k = R.settledSpread(), [l, r] = R.pagesOfSpread(k);
          const rc = (side) => { const w = R.pageRectWorld(side, [0, 0, 1, 1]), a = R.worldToScreen(w.x0, w.y0), b = R.worldToScreen(w.x1, w.y1); return { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) }; };
          const pages = [l > 0 && rc(-1), r > 0 && rc(1)].filter(Boolean);
          const box = { x0: Math.min(...pages.map(q => q.x0)), x1: Math.max(...pages.map(q => q.x1)), y0: Math.min(...pages.map(q => q.y0)), y1: Math.max(...pages.map(q => q.y1)) };
          const vis = el => el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden';
          const tools = [...document.querySelectorAll('#bottom .bar .tool, #bottom .bar .folio')].filter(vis).filter(e => document.body.classList.contains('listening') || !e.closest('#listenBar')).map(e => { const q = e.getBoundingClientRect(); const hit = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
            return { id: e.id || e.className, x0: q.left, x1: q.right, y0: q.top, y1: q.bottom, ok: !!hit && (hit === e || e.contains(hit)) }; });
          const b = document.body.classList, bot = document.getElementById('bottom'), h = document.getElementById('fvHandle').getBoundingClientRect();
          return { fv: b.contains('fv'), chrome: b.contains('chrome'), barOpacity: +getComputedStyle(bot).opacity, box, tools, vw: innerWidth, vh: innerHeight,
            handle: { x: h.left + h.width / 2, y: h.top + h.height / 2, shown: h.width > 0 && +getComputedStyle(document.getElementById('fvHandle')).opacity > 0.5 },
            strip: vis(document.getElementById('strip')), top: vis(document.querySelector('#top .mast')) };
        });
        const cdp = touchy ? await fctx.newCDPSession(p) : null;
        const tp = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((q, i) => ({ x: q[0], y: q[1], id: i })) });
        const tap = async (x, y) => { await tp('touchStart', [[x, y]]); await sleep(40); await tp('touchEnd', []); };
        const g0 = await geo();
        await shot(p, `fv-${tag}-before`);
        await p.keyboard.press('v'); await sleep(600);
        if (!touchy) await p.mouse.move(g0.vw / 2, g0.vh / 2);
        await sleep(3400);
        const g1 = await geo();
        await notBlank(p, `fv-${tag}-on`, L('pages drawn'));
        const h0 = g0.box.y1 - g0.box.y0, h1 = g1.box.y1 - g1.box.y0;
        check(L('masthead and thumbnail strip are gone'), g1.fv && !g1.strip && !g1.top);
        check(L('the toolbar tucks itself away'), !g1.chrome && g1.barOpacity < 0.05 && !g1.tools.some(t => t.ok), `opacity ${g1.barOpacity}, tappable: ${g1.tools.filter(t => t.ok).map(t => t.id).join(', ') || 'none'}`);
        const tall = g1.box.y0 <= 12 && g1.box.y1 >= g1.vh - 12, wide = g1.box.x0 <= 12 && g1.box.x1 >= g1.vw - 12;
        check(L('the pages fill the screen (top to bottom, or side to side)'), tall || wide, `page ${Math.round(g1.box.x0)}–${Math.round(g1.box.x1)} × ${Math.round(g1.box.y0)}–${Math.round(g1.box.y1)} on ${g1.vw}×${g1.vh}`);
        check(L('pages are bigger than in the normal view'), h1 > h0 * 1.04, `page height ${Math.round(h0)} → ${Math.round(h1)} px of ${g1.vh}`);
        if (touchy) check(L('a handle shows where the toolbar is'), g1.handle.shown && g1.handle.y > g1.vh - 30);
        // bring it back: the mouse near the bottom, or a finger on the handle
        if (touchy) await tap(g1.handle.x, g1.handle.y); else await p.mouse.move(g1.vw / 2, g1.vh - 40, { steps: 4 });
        await sleep(600);
        const g2 = await geo();
        await shot(p, `fv-${tag}-toolbar`);
        const offs = g2.tools.filter(t => t.x0 < 0 || t.y0 < 0 || t.x1 > g2.vw + 0.5 || t.y1 > g2.vh + 0.5 || !t.ok).map(t => t.id);
        check(L(touchy ? 'tapping the handle brings the toolbar back, every tool on screen and tappable' : 'the mouse near the bottom brings the toolbar back, every tool on screen and tappable'), g2.chrome && g2.barOpacity > 0.95 && !offs.length && g2.tools.length >= 8, offs.length ? offs.join(', ') : `${g2.tools.length} tools`);
        // a keyboard user tabbing into the toolbar keeps it out while a button there has focus
        if (!touchy) {
          await p.mouse.move(g1.vw / 2, g1.vh / 2); await sleep(4200);
          await p.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
          await p.keyboard.press('Tab'); await sleep(300);
          const inBar = await p.evaluate(() => document.getElementById('bottom').contains(document.activeElement));
          await sleep(4200);
          const kbKeep = await p.evaluate(() => document.body.classList.contains('chrome') && document.getElementById('bottom').contains(document.activeElement));
          check(L('Tab into the toolbar shows it, and it stays while a button there has focus'), inBar && kbKeep, JSON.stringify({ inBar, after4s: kbKeep }));
          await p.mouse.click(g1.vw / 2, g1.vh / 2); await p.mouse.move(g1.vw / 2, g1.vh - 40, { steps: 4 }); await sleep(600);
        }
        // the look menu keeps it out while open
        if (touchy) { const b = await p.$eval('#bLook', e => { const q = e.getBoundingClientRect(); return [q.left + q.width / 2, q.top + q.height / 2]; }); await tap(b[0], b[1]); } else await p.click('#bLook');
        await sleep(450);
        const lm = await p.evaluate(() => { const m = document.getElementById('lookMenu'); if (m.hidden) return { open: false }; const r = m.getBoundingClientRect(); const b = m.querySelectorAll('[data-look]')[1].getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return { open: true, x0: Math.round(r.left), y0: Math.round(r.top), x1: Math.round(r.right), y1: Math.round(r.bottom), tappable: !!hit && m.contains(hit) }; });
        await shot(p, `fv-${tag}-look-menu`);
        if (!touchy) await p.mouse.move(g1.vw / 2, g1.vh / 2);
        await sleep(4200);
        const keep = await p.evaluate(() => document.body.classList.contains('chrome') && !document.getElementById('lookMenu').hidden);
        check(L('reading-look menu opens on screen and the toolbar waits while it is open'), lm.open && lm.x0 >= 0 && lm.y0 >= 0 && lm.x1 <= g1.vw && lm.y1 <= g1.vh && lm.tappable && keep, JSON.stringify({ ...lm, stillOpenAfter4s: keep }));
        await p.keyboard.press('Escape').catch(() => {}); await p.evaluate(() => { document.getElementById('lookMenu').hidden = true; });
        await sleep(4500);
        const gone = await p.evaluate(() => !document.body.classList.contains('chrome'));
        check(L('the toolbar tucks away again when left alone'), gone);
        if (touchy) {
          // a tap on the page itself doesn't bring the toolbar back
          const cx = (g1.box.x0 + g1.box.x1) / 2 + (g1.box.x1 - g1.box.x0) * 0.22, cy = (g1.box.y0 + g1.box.y1) / 2;
          // pinch open between two fingers, and the spot between them stays put
          const worldAt = () => p.evaluate(([x, y]) => { const v = window.__read.view; const nx = x / v.vw * 2 - 1, ny = 1 - y / v.vh * 2; return { x: (nx - v.tx) / v.zoom, y: (ny - v.ty) / v.zoom }; }, [cx, cy]);
          const w0 = await worldAt();
          await tp('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
          for (let i = 1; i <= 14; i++) { const d = 30 + i * 4.5; await tp('touchMove', [[cx - d, cy], [cx + d, cy]]); await sleep(20); }
          await sleep(150);
          const zMid = await p.evaluate(() => window.__read.view.zoom), w1 = await worldAt();
          await shot(p, `fv-${tag}-pinch`);
          await tp('touchEnd', []); await sleep(500);
          const drift = Math.hypot(w1.x - w0.x, w1.y - w0.y);
          check(L('pinching open zooms in around the fingers'), zMid > 2.5 && drift < 0.02, `zoom ${zMid.toFixed(2)}×, the spot between the fingers moved ${drift.toFixed(3)}`);
          const t0x = await p.evaluate(() => window.__read.view.tx);
          await tp('touchStart', [[cx - 60, cy], [cx + 60, cy]]);
          for (let i = 1; i <= 8; i++) { await tp('touchMove', [[cx - 60 - i * 15, cy], [cx + 60 - i * 15, cy]]); await sleep(20); }
          await tp('touchEnd', []); await sleep(400);
          const t1x = await p.evaluate(() => window.__read.view.tx);
          check(L('two fingers drag the zoomed page around'), Math.abs(t1x - t0x) > 0.05, `pan ${t0x.toFixed(2)} → ${t1x.toFixed(2)}`);
          await tp('touchStart', [[cx - 170, cy], [cx + 170, cy]]);
          for (let i = 1; i <= 14; i++) { const d = 170 - i * 11; await tp('touchMove', [[cx - d, cy], [cx + d, cy]]); await sleep(20); }
          await tp('touchEnd', []); await sleep(900);
          const zBack = await p.evaluate(() => window.__read.view.zoomTarget);
          check(L('pinching closed goes back to the whole spread'), zBack <= 1.001, `zoom ${zBack.toFixed(2)}×`);
          await tap(cx, cy); await sleep(60); await tap(cx, cy); await sleep(1300);
          const zDbl = await p.evaluate(() => window.__read.view.zoomTarget);
          await shot(p, `fv-${tag}-double-tap`);
          await tap(cx, cy); await sleep(60); await tap(cx, cy); await sleep(1300);
          const zDbl2 = await p.evaluate(() => window.__read.view.zoomTarget);
          check(L('double tap zooms in, a second double tap comes back'), zDbl > 1.3 && zDbl2 <= 1.001, `${zDbl.toFixed(2)}× → ${zDbl2.toFixed(2)}×`);
          const s0 = await spread(p);
          const gx = g1.box.x1 - (g1.box.x1 - g1.box.x0) * 0.04, gy = cy + 40;
          await tp('touchStart', [[gx, gy]]);
          for (let i = 1; i <= 12; i++) { await tp('touchMove', [[gx - (g1.box.x1 - g1.box.x0) * 0.6 * i / 12, gy - 10 * i / 12]]); await sleep(16); }
          await tp('touchEnd', []); await settled(p); await sleep(500);
          check(L('swiping turns the page'), (await spread(p)) > s0, `${s0} → ${await spread(p)}`);
          const hidden = await p.evaluate(() => !document.body.classList.contains('chrome'));
          check(L('reading with fingers (pinch, taps, swipes on the page) leaves the toolbar tucked away'), hidden);
        }
        // Listen brings the toolbar out with its player
        await p.keyboard.press('a'); await sleep(1500);
        const pl = await p.evaluate(() => { const b = document.getElementById('laPlay').getBoundingClientRect(), v = document.getElementById('laVoiceBtn').getBoundingClientRect(); return { on: document.body.classList.contains('listening'), chrome: document.body.classList.contains('chrome'), play: [b.left, b.top, b.right, b.bottom].map(Math.round), voice: [v.left, v.top, v.right, v.bottom].map(Math.round) }; });
        await sleep(3500);
        const plStill = await p.evaluate(() => document.body.classList.contains('chrome'));
        await shot(p, `fv-${tag}-listen`);
        const inside = r => r[0] >= 0 && r[1] >= 0 && r[2] <= g1.vw && r[3] <= g1.vh && r[2] - r[0] > 20;
        check(L('Listen brings the toolbar out with its player, and it stays while reading aloud'), pl.on && pl.chrome && plStill && inside(pl.play) && inside(pl.voice), JSON.stringify({ ...pl, after5s: plStill }));
        await p.keyboard.press('Escape'); await sleep(300); await p.keyboard.press('Escape'); await sleep(500);
        // it stays on after a reload, and V puts the normal view back
        await p.reload({ waitUntil: 'domcontentloaded' }); await waitFor(p, () => window.__ready === true, null, 60000); await sleep(800);
        const g3 = await geo();
        check(L('stays on after reopening'), g3.fv && Math.abs((g3.box.y1 - g3.box.y0) - h1) < 3, `page height ${Math.round(g3.box.y1 - g3.box.y0)} px`);
        await p.keyboard.press('v'); await sleep(800);
        const g4 = await geo();
        await shot(p, `fv-${tag}-off`);
        check(L('V again brings back the normal toolbar and strip'), !g4.fv && g4.barOpacity > 0.95 && (g4.strip || g0.strip === false) && Math.abs((g4.box.y1 - g4.box.y0) - h0) < 3, `page height ${Math.round(g4.box.y1 - g4.box.y0)} px`);
      } catch (e) { check(L('ran to the end'), false, e.stack.split('\n').slice(0, 3).join(' | ')); }
      await p.evaluate(() => localStorage.setItem('mag.fullview', '0')).catch(() => {});
      await p.goto('about:blank').catch(() => {});   // closes the reader properly, so a half-loaded voice isn't taken for a crash
      const v = p.video(); await p.close(); await fctx.close();
      try { fs.renameSync(await v.path(), path.join(OUT, `fullview-${tag}.webm`)); } catch (e) { log('video:', e.message); }
      errLaptop.push(...errs);
    }
  }

  check('No uncaught errors in the browser console', errLaptop.length === 0, errLaptop.slice(0, 5).join(' || '));
  await browser.close();

  // keep only the named videos (laptop / iphone) as mp4; drop Playwright's hashed copies and blank start pages
  for (const f of fs.readdirSync(OUT).filter(f => /^page@.*\.webm$/.test(f))) fs.rmSync(path.join(OUT, f));
  for (const f of fs.readdirSync(OUT).filter(f => f.endsWith('.webm'))) {
    const src = path.join(OUT, f), dst = src.replace(/\.webm$/, '.mp4');
    try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', dst]); fs.rmSync(src); } catch (e) {}
  }
  const checks = results.filter(r => !r.note), pass = checks.filter(r => r.ok).length;
  const md = [`# MagXperience journeys — ${STAMP}`, '', `URL: ${URL0}  ·  ${pass}/${checks.length} checks passed`, '',
    '| | Check | Detail |', '|---|---|---|', ...results.map(r => `| ${r.note ? 'ℹ️' : r.ok ? '✅' : '❌'} | ${r.name} | ${r.detail.replace(/\|/g, '\\|')} |`), '',
    'Screenshots and videos are in this folder.'].join('\n');
  fs.writeFileSync(path.join(OUT, 'report.md'), md);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ url: URL0, stamp: STAMP, results }, null, 2));
  log(`${pass}/${checks.length} passed. Report: ${path.relative(ROOT, OUT)}/report.md`);
  process.exit(pass === checks.length ? 0 : 1);
})();
