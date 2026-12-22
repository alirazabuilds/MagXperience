---
name: run-magxperience
description: Launch MagXperience locally and drive it like a reader in headless Chromium (import a magazine, book and paper; turn pages; guided reading; Listen with voice switching; library shelves; iPhone screen). Use to run, screenshot or verify any change to the app before opening a PR.
---

# Run and verify MagXperience

MagXperience is a static web app (no build step): `index.html` → `library.js` → `app.js`
(WebGL page curl), `pdfimport.js` (PDF → pages, in the browser), `readaloud.js` +
`tts-worker.js` (Kokoro voice). Tests passing is not enough here: most bugs only show up
in a real browser (black canvas on a phone, a voice that lags, a toolbar off screen).
So every change is checked by **walking the app the way a reader would** and keeping proof.

## 1. Setup (once per container or laptop)

```bash
.claude/skills/run-magxperience/scripts/setup.sh
```

- Needs node 18+, npm, python3, git, curl, and ffmpeg (for mp4 videos). Installs Playwright
  and its Chromium into the gitignored `.tools/` unless node can already find Playwright.
- Copies pdf.js 6.5.438 from the npm registry into the gitignored `pdfjs/`. On `localhost` the app
  loads it instead of `cdn.jsdelivr.net`, which sandboxed containers usually can't reach. If you bump
  the version in `pdfimport.js`, bump it in `setup.sh` too. The voice engine and model are in the
  repo (`voice/`), so they need no setup.
- **Verify with the owner's real documents** (project rule, 2026-12-19: made-up PDFs missed bugs that real
  ones showed). Setup copies them from the Claude project's shared folder `/mnt/project-files/verify-docs/`
  (or `$MAGX_DOCS`) into the gitignored `test-pdfs/real/`:
  - `magazine-scientific-american-fw2026.pdf`: Scientific American Special Edition, 128 pp, print
    spreads, photos across the gutter, no bookmarks, JPEG2000 images
  - `book-how-to-think-clearly.pdf`: Tom Chatfield, *How to Think Clearly*, 211 pp, 19 bookmarks
  - `paper-attention-is-all-you-need.pdf`: arXiv 1706.03762 (downloaded if missing)

  The magazine and book are copyrighted. **Never commit them, upload them anywhere, or copy them
  into the repo.** If they are missing, ask the repo owner for them. `journeys.cjs` fails on a missing real
  document unless you pass `--synthetic`.
- Also writes synthetic PDFs (`test-magazine.pdf` 24 pp, `test-book.pdf` 174 pp, original text)
  and a second arXiv paper. Use them with `--synthetic` for quick checks or where the real files
  can't be had. They are not enough to verify a PR.
- The voice (`voice/`, 113 MB) is served by the local server itself on the first Listen run.

## 2. Serve

```bash
.claude/skills/run-magxperience/scripts/serve.sh          # http://localhost:8090/
lsof -ti:8090 -sTCP:LISTEN | xargs -r kill                # stop
```

It must be `localhost` (not 0.0.0.0 or an IP) so the local pdf.js / voice copies are used.

## 3. Walk the journeys

```bash
node .claude/skills/run-magxperience/scripts/journeys.cjs                 # everything with the real documents, fresh library (~7 min)
node .claude/skills/run-magxperience/scripts/journeys.cjs --keep-library --only listen,phone
```

Journeys (`--only` takes a comma list): `import`, `turns`, `guided`, `contents`, `listen`,
`shelves`, `phone`, `fullview`. `import` wipes the test browser profile and re-imports the three real documents (or the synthetic ones with `--synthetic`);
later runs can reuse it with `--keep-library`.

| Journey | What a reader does | What is checked |
|---|---|---|
| import | Adds the magazine, book and paper in one go via the shelf's file picker | All convert; each lands on the right shelf |
| turns | → key, toolbar ›, drags the bottom-right corner, ← | Spread changes each time; not a black canvas; mid-curl screenshot |
| guided | Space, Space, Esc on a text spread | Zooms into column 1, moves to column 2, back to the spread |
| contents | C, picks an entry; G | Bookmarks show as contents; jump works; page grid opens |
| listen | A, waits for the voice, opens the voice menu, picks another voice, Esc, Esc | Voice starts; words move; switch keeps the same sentence; no stray sentence in the old voice; Esc closes menu then stops. Time to switch is recorded (ℹ️), since it depends on the machine |
| shelves | Opens the book and a paper, goes to the back cover, opens the library | Book has chapters; paper outline has numbered sections + "Figures and tables"; magazine shows under Finished |
| fullview | Presses V with a mouse (1440×900), in an installed-app window (1536×1000), on a touch laptop (1536×864), a tablet both ways round and a phone on its side; waits; brings the toolbar back (mouse near the bottom, or a tap on the handle); opens the look menu; pinches open and closed, drags with two fingers, double taps, swipes; starts Listen; reloads; presses V again | Pages fill the screen (top to bottom, or side to side) and are bigger; the toolbar tucks away and nothing of it can be tapped; it comes back with every tool on screen and tappable; it waits while the look menu is open and tucks away again after; the spot between the fingers stays under them; double tap in and out; swipe turns; finger reading leaves it tucked away; Listen brings it out with the player and keeps it; remembered after reload; V restores the normal view |
| phone | Same profile as an iPhone 15 (393×659 viewport, touch, DPR 3) | Library loads; magazine opens and is not black; nothing spills off the side; a thumb swipe on the page turns it; landscape isn't black |

Every run also fails on uncaught console errors.

Output: `test-output/<timestamp>/` with `report.md` (✅/❌ per check), `report.json`,
numbered screenshots and one `.mp4` per viewport. Exit code 0 only if all checks pass.

**Look at the screenshots**, at least the ones for the area you changed. A check can pass
while something looks wrong (overlapping text, wrong colours, a half-drawn page).

## 4. Verify a change (do this before every PR)

1. Run `setup.sh` (if needed), `serve.sh`, then the full `journeys.cjs`.
2. If your change touches something no journey covers, add a check to `journeys.cjs` in the
   same PR (keep it reader-shaped: press, click, swipe, then look).
3. Open the screenshots for your area. Fix anything broken and re-run only the journeys
   that failed (`--keep-library --only …`).
4. In the PR description, paste the `report.md` table and say what you looked at. Attach
   the key screenshots or the mp4 in the project thread for the owner. If a check still fails for a
   reason outside the PR, say so plainly in the PR rather than hiding it.

5. After opening the PR, give the owner its preview link to try before merging, with one line on what to
   try: `https://deploy-preview-<PR number>--visionary-naiad-bed564.netlify.app/` (the exact link is in the Netlify
   status on the PR). Wait until that status is green. The preview is a separate site: its shelf starts empty, and
   unlike localhost it runs the service worker, the CDN copy of pdf.js and the multi-core voice, as the live app does.

## Hooks the driver relies on

If you rename these in the app, update `journeys.cjs`:
`window.__ready`, `window.__read` (`targetSpread`, `turns`, `guide`, `view`,
`pageRectWorld`, `worldToScreen`), `window.READ.state()` (`on`, `playing`, `idx`, `word`,
`voice`, `device`), localStorage `mag.lib.v1` (library cache), element ids `#libFile`,
`#lib [data-k]`, `#lib [data-f]`, `#tocList`, `#grid`, `#bNext`, `#bToc`, `#listenBar` (the player group inside the toolbar; `body.listening` while on),
`#laVoiceBtn`, `#laVoices`, `#laVoiceList [data-v]`, `#bottom .bar`, `#bView`, `#fvHandle`, `#bLook`, `#lookMenu`, `#laPlay`, `#strip`, body classes `fv` / `chrome`, localStorage `mag.fullview`, `window.__read.view` (`zoom`, `zoomTarget`, `tx`, `ty`, `vw`, `vh`).

## Gotchas

- The page curl needs WebGL; the driver launches Chromium with SwiftShader
  (`--use-angle=swiftshader`), so it works without a GPU. Screenshots are real frames.
- The service worker only registers on https (or with `?sw`), so local runs never serve
  stale files. `serve.py` sends the isolation headers itself, so the voice runs multi-threaded
  like on GitHub Pages after the first visit. `MAGX_COEP=off serve.sh` gives the single-core
  worst case (a first visit, before the service worker is installed).
- Last-used voice is remembered per browser (`mag.voice`), so the listen journey switches
  to a voice different from the current one.
- The voice menu stays open after a pick on purpose (to try several voices); the first Esc
  closes it, the second stops listening.
- A swipe must start on the page itself; swipes that start on the desk are not turns.
