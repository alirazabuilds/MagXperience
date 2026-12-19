# Magazine Reader

A magazine shelf for PDF magazines. Pages turn like real paper (WebGL page curl), with guided column-by-column reading, zoom, and five reading looks (Gallery, Antique, Candlelight, Sunday, Newsprint).

- **Magazines and books**, each on its own shelf. Add several PDFs at once; they are converted in the background and the work resumes if the tab is reloaded.
- **Read aloud** (headphones button or A): a natural AI voice (Kokoro, 8 voices) reads to you, running on your own computer, free, with no account or key. The bottom toolbar turns into the player. The camera follows the column being read, a highlighter marks the sentence and the spoken word under the ink, pages turn by themselves, and pictures, charts and sidebars get their own stop with their captions read. Changing the voice or speed carries on from the same word. The voice downloads once (about 90 MB, or about 310 MB on a graphics card) and then works offline. While listening: Space pauses, ← → skip a sentence, ↑ ↓ jump a column, Esc stops; laptop media keys work too.
- **Night reading** for the Gallery look (moon button or N): a dim, warm page on a dark desk, never inverted.
- **No server, no account.** Open the page, add a PDF. It is turned into pages inside your browser and saved in that browser's storage (IndexedDB). Nothing is uploaded anywhere.
- **Works offline** once it has been opened, and can be installed as an app (Chrome or Edge: install icon in the address bar).
- This repository holds only the app's code. No magazines are included.

Keys: ← → turn pages, Space guided reading, A read aloud, C contents, G all pages, M reading look, L library, F full screen.

## Developing

Every change is checked in a real browser before its pull request, by walking the app like a reader: importing a magazine, a book and papers, turning pages, guided reading, Listen with a voice change, the library shelves, and a phone-sized screen. Checks use real documents (a magazine, a book and a research paper) kept outside this repo; the steps and scripts are in [.claude/skills/run-magxperience](.claude/skills/run-magxperience/SKILL.md):

```bash
.claude/skills/run-magxperience/scripts/setup.sh    # once: local pdf.js + voice engine, test documents
.claude/skills/run-magxperience/scripts/serve.sh    # http://localhost:8090/
node .claude/skills/run-magxperience/scripts/journeys.cjs   # report, screenshots and videos in test-output/
```
