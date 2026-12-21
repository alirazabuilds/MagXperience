#!/usr/bin/env bash
# Rebuilds everything in voice/ from its sources. Needs node 18+, npm, python3 with onnx and numpy, and
# network access to registry.npmjs.org and huggingface.co. After a rebuild, rename VOICE in sw.js.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; V="$(dirname "$HERE")"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
npm init -y >/dev/null
npm install --silent @huggingface/transformers@4.3.2 kokoro-js@1.2.1 esbuild@0.28.2
# kokoro-js 1.2.1 asks for transformers.js 3; use the hoisted 4.3.2 (newer onnxruntime: faster, and its 16-bit math works)
rm -rf node_modules/kokoro-js/node_modules/@huggingface
cp "$HERE/entry.js" "$HERE/stub.js" .   # built from here, next to node_modules
S=./stub.js
npx esbuild entry.js --bundle --format=esm --platform=browser --minify --legal-comments=eof --outfile="$V/engine.js" \
  --alias:fs="$S" --alias:path="$S" --alias:fs/promises="$S" --alias:url="$S" --alias:sharp="$S" --alias:onnxruntime-node="$S"
node "$HERE/unflag.cjs" "$V/engine.js"
mkdir -p "$V/ort"
cp node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.{mjs,wasm} "$V/ort/"
# the model: tokenizer, config and voices as they are; the weights packed to 8 bits in blocks of 128
H=https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main
K="$V/kokoro"; mkdir -p "$K/onnx" "$K/voices"
for f in config.json tokenizer.json tokenizer_config.json; do curl -sfL "$H/$f" -o "$K/$f"; done
for v in af_heart af_bella bf_emma am_michael am_fenrir am_puck bm_george bm_fable; do curl -sfL "$H/voices/$v.bin" -o "$K/voices/$v.bin"; done
curl -sfL "$H/onnx/model.onnx" -o model.onnx
python3 "$HERE/pack_weights.py" model.onnx packed model
cp packed/model.onnx "$K/onnx/model.onnx"
split -b 30000000 -d -a 2 --additional-suffix=.bin packed/model.q "$K/onnx/model.q."
python3 - "$K/onnx" packed/model.qidx.json <<'PY'
import json, os, sys, glob
d, src = sys.argv[1], sys.argv[2]
x = json.load(open(src))
x['parts'] = [[os.path.basename(p), os.path.getsize(p)] for p in sorted(glob.glob(os.path.join(d, 'model.q.*.bin')))]
json.dump(x, open(os.path.join(d, 'model.qidx.json'), 'w'), separators=(',', ':'))
PY
echo "voice/ rebuilt. Rename VOICE in sw.js so browsers fetch the new files."
