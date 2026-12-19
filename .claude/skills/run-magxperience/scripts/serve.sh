#!/usr/bin/env bash
# Serve MagXperience at http://localhost:${PORT:-8090}/ from the repo root (static files, no build step).
# localhost matters: on localhost the app loads pdf.js and the voice engine from pdfjs/ and vendor/.
# Stop:  lsof -ti:${PORT:-8090} -sTCP:LISTEN | xargs -r kill
set -euo pipefail
PORT="${PORT:-8090}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
if curl -sf "http://localhost:$PORT/index.html" >/dev/null; then echo "Already serving on $PORT"; exit 0; fi
cd "$ROOT"
# setsid: keep serving after the shell that started it exits
setsid nohup python3 -m http.server "$PORT" --bind 127.0.0.1 >/tmp/magx-serve.log 2>&1 < /dev/null &
timeout 20 bash -c "until curl -sf http://localhost:$PORT/index.html >/dev/null; do sleep 0.3; done"
echo "Serving $ROOT at http://localhost:$PORT/"
