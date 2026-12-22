# MagXperience

A reading shelf for PDF magazines, books and research papers. Pages turn like real paper (WebGL page curl), with guided column-by-column reading, zoom, and five reading looks (Gallery, Antique, Candlelight, Sunday, Newsprint).

- **Magazines, books and papers**, each on its own shelf. Add several PDFs at once; they are converted in the background and the work resumes if the tab is reloaded.
- **Full-height view** (the ↕ button or V), made for reading with your fingers on touch laptops, tablets and phones, and for the installed app: the masthead and thumbnail strip go and the pages fill the screen, with only a thin margin (the browser goes full screen too where it can). The usual toolbar floats over the bottom of the pages and tucks itself away; it comes back when the mouse nears the bottom of the screen or a finger taps the small handle at the bottom edge (or the desk beside the pages), and tucks away again after a few seconds alone. It stays out while a menu is open or the voice is reading. With fingers: pinch to zoom around the spot between them, drag with two fingers while zoomed, double tap to zoom into a column and back, swipe a page to turn it. The choice is remembered.
- **Read aloud** (headphones button or A): a natural AI voice (Kokoro, 8 voices) reads to you, running on your own computer, free, with no account or key. The bottom toolbar changes shape into the player (back, play, forward, voice and speed), and changes back when you stop. The camera follows the column being read, a highlighter marks the sentence and the spoken word under the ink, pages turn by themselves, and pictures, charts and sidebars get their own stop with their captions read. Changing the voice or speed carries on from the same word. The voice downloads once (about 90 MB; about 310 MB on a dedicated graphics card) and stays through app updates, then works offline. Sentences already heard, and the first words of the page you are on, are kept ready so Listen starts at once. Phones use the small voice. While listening: Space pauses, ← → skip a sentence, ↑ ↓ jump a column, Esc stops; laptop media keys work too.
- **Night reading** for the Gallery look (moon button or N): a dim, warm page on a dark desk, never inverted.
- **No server, no account.** Open the page, add a PDF. It is turned into pages inside your browser and saved in that browser's storage (IndexedDB). Nothing is uploaded anywhere.
- **Works offline** once it has been opened, and can be installed as an app (Chrome or Edge: install icon in the address bar).
- This repository holds only the app's code. No magazines are included.

Keys: ← → turn pages, Space guided reading, A read aloud, C contents, G all pages, M reading look, L library, F full screen, V full-height view.

## Developing

Every change is checked in a real browser before its pull request, by walking the app like a reader: importing a magazine, a book and papers, turning pages, guided reading, Listen with a voice change, the library shelves, and a phone-sized screen. Checks use real documents (a magazine, a book and a research paper) kept outside this repo; the steps and scripts are in [.claude/skills/run-magxperience](.claude/skills/run-magxperience/SKILL.md):

```bash
.claude/skills/run-magxperience/scripts/setup.sh    # once: local pdf.js + voice engine, test documents
.claude/skills/run-magxperience/scripts/serve.sh    # http://localhost:8090/
node .claude/skills/run-magxperience/scripts/journeys.cjs   # report, screenshots and videos in test-output/
```

### Trying a pull request before merging

Each pull request gets its own copy of the app from Netlify at `https://deploy-preview-<PR number>--visionary-naiad-bed564.netlify.app/`, updated on every push (settings in [netlify.toml](netlify.toml)). A preview has its own web address, so its shelf starts empty and nothing done there touches the library in the live app. The live app is still published by GitHub Pages when a pull request is merged.
