#!/usr/bin/env bash
# Serve MagXperience at http://localhost:${PORT:-8090}/ from the repo root (static files, no build step).
# localhost matters: on localhost the app loads pdf.js from pdfjs/. serve.py adds the cross-origin isolation
# headers the service worker adds on GitHub Pages (MAGX_COEP=require-corp to test Safari's, =off for none).
# Stop:  lsof -ti:${PORT:-8090} -sTCP:LISTEN | xargs -r kill
set -euo pipefail
PORT="${PORT:-8090}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
if curl -sf "http://localhost:$PORT/index.html" >/dev/null; then echo "Already serving on $PORT"; exit 0; fi
cd "$ROOT"
# setsid: keep serving after the shell that started it exits
setsid nohup python3 "$HERE/serve.py" "$PORT" >/tmp/magx-serve.log 2>&1 < /dev/null &
timeout 20 bash -c "until curl -sf http://localhost:$PORT/index.html >/dev/null; do sleep 0.3; done"
echo "Serving $ROOT at http://localhost:$PORT/"
