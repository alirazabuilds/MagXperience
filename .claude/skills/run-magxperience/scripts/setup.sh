#!/usr/bin/env bash
# One-time setup for running MagXperience locally (cold Linux container or a laptop).
# - Copies pdf.js, kokoro-js and the ONNX runtime from the npm registry into the
#   gitignored pdfjs/ and vendor/ folders. On localhost the app loads these instead of
#   cdn.jsdelivr.net (which sandboxed containers often can't reach).
# - Makes the test PDFs (magazine, book) and downloads two arXiv papers into test-pdfs/.
# - Installs Playwright and its Chromium into the gitignored .tools/ if node can't already find them.
# Needs: node 18+, npm, python3, git, curl (and ffmpeg for mp4 videos; without it they stay .webm).
# Safe to re-run: skips anything already present.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

PDFJS=6.5.438                                   # must match CDN in pdfimport.js
KOKORO=1.2.1                                    # must match CDN in tts-worker.js
ORT=1.22.0-dev.20250409-89f8206ba4              # the ONNX runtime that kokoro.web.js 1.2.1 was built against

if [ ! -f pdfjs/pdf.min.mjs ]; then
  echo "== pdf.js $PDFJS"
  (cd "$TMP" && npm pack --silent "pdfjs-dist@$PDFJS" >/dev/null && mkdir p && tar xzf pdfjs-dist-*.tgz -C p)
  mkdir -p pdfjs
  cp "$TMP"/p/package/build/pdf.min.mjs "$TMP"/p/package/build/pdf.worker.min.mjs pdfjs/
  cp -r "$TMP"/p/package/{wasm,cmaps,standard_fonts,iccs} pdfjs/
fi
if [ ! -f vendor/kokoro.web.js ] || [ ! -f vendor/ort/ort-wasm-simd-threaded.wasm ]; then
  echo "== kokoro-js $KOKORO + onnxruntime-web $ORT"
  (cd "$TMP" && npm pack --silent "kokoro-js@$KOKORO" "onnxruntime-web@$ORT" >/dev/null \
     && mkdir k o && tar xzf kokoro-js-*.tgz -C k && tar xzf onnxruntime-web-*.tgz -C o)
  mkdir -p vendor/ort
  cp "$TMP"/k/package/dist/kokoro.web.js vendor/
  cp "$TMP"/o/package/dist/ort-wasm-simd-threaded*.{mjs,wasm} vendor/ort/
fi

echo "== Playwright + Chromium (the browser the journeys drive)"
if node -e "require('playwright')" 2>/dev/null; then
  echo "  using the Playwright already installed"
elif [ -f .tools/node_modules/playwright/package.json ]; then
  echo "  using .tools/node_modules/playwright"
else
  npm install --silent --no-save --prefix .tools playwright >/dev/null
  (cd .tools && npx --yes playwright install --with-deps chromium) || (cd .tools && npx --yes playwright install chromium)
fi

echo "== test PDFs"
mkdir -p test-pdfs
python3 -c "import reportlab, pypdf" 2>/dev/null || pip install -q reportlab pypdf
[ -f test-pdfs/test-magazine.pdf ] && [ -f test-pdfs/test-book.pdf ] || python3 -I "$HERE/make_test_pdfs.py" test-pdfs
for id in 1706.03762 1512.03385; do
  [ -s "test-pdfs/arxiv-$id.pdf" ] || curl -sfL -A "magxperience-tests" -o "test-pdfs/arxiv-$id.pdf" "https://arxiv.org/pdf/$id" \
    || echo "  (could not download arXiv $id; the paper journey will be skipped)"
done
ls -la test-pdfs
echo "Setup done."
