# MagXperience

A reading shelf for PDF magazines, books and research papers. Pages turn like real paper (WebGL page curl), with guided column-by-column reading, zoom, and five reading looks (Gallery, Antique, Candlelight, Sunday, Newsprint).

- **Magazines, books and papers**, each on its own shelf. Add several PDFs at once; they are converted in the background and the work resumes if the tab is reloaded.
- **Full-height view** (the ↕ button or V), made for touch screens (touch laptops, tablets, foldables, phones on their side): the masthead and thumbnail strip go, the pages run from the top of the screen to the bottom (the browser goes full screen too where it can), and the tools move into the empty space: two slim rails at the screen's sides beside a landscape spread, or the bar under the pages when the screen is tall. With fingers: pinch to zoom around the spot between them, drag with two fingers while zoomed, double tap to zoom into a column and back, swipe a page to turn it. The choice is remembered.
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
