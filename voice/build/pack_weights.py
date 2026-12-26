# Weight-only int8 (blocks of 128, fp32 scale) packing of an ONNX model's external data.
# Outputs: <out>/<name>.onnx (graph whose weights live in <name>.onnx_data, fp32), <out>/<name>.q (packed weights),
# <out>/<name>.qidx.json (where each tensor goes when unpacked). tts-worker.js unpacks them in the browser.
import onnx, numpy as np, sys, os, json
from onnx.external_data_helper import convert_model_to_external_data, load_external_data_for_model
src, out, name = sys.argv[1], sys.argv[2], sys.argv[3]
B = 128
m = onnx.load(src)  # loads external data too
convert_model_to_external_data(m, all_tensors_to_one_file=True, location=name + '.onnx_data', size_threshold=1024)
os.makedirs(out, exist_ok=True)
onnx.save(m, os.path.join(out, name + '.onnx'))
g = onnx.load(os.path.join(out, name + '.onnx'), load_external_data=False)
data = open(os.path.join(out, name + '.onnx_data'), 'rb').read()
items = []
for t in g.graph.initializer:
    if t.data_location == onnx.TensorProto.EXTERNAL:
        d = {e.key: e.value for e in t.external_data}
        items.append((int(d.get('offset', 0)), int(d['length']), t.data_type))
items.sort()
blob = bytearray(); idx = []
for off, ln, dt in items:
    raw = data[off:off + ln]
    if dt == onnx.TensorProto.FLOAT and ln >= 4096:
        w = np.frombuffer(raw, dtype=np.float32)
        n = w.size; nb = (n + B - 1) // B
        wp = np.zeros(nb * B, np.float32); wp[:n] = w
        wb = wp.reshape(nb, B); s = np.abs(wb).max(1) / 127.0; s[s == 0] = 1
        q = np.clip(np.round(wb / s[:, None]), -127, 127).astype(np.int8).ravel()[:n]
        while len(blob) % 4: blob.append(0)
        idx.append([off, n, len(blob), 1])
        blob += s.astype(np.float32).tobytes(); blob += q.tobytes()
    else:
        while len(blob) % 4: blob.append(0)
        idx.append([off, ln, len(blob), 0]); blob += raw
open(os.path.join(out, name + '.q'), 'wb').write(blob)
json.dump({'size': len(data), 'block': B, 'items': idx}, open(os.path.join(out, name + '.qidx.json'), 'w'))
os.remove(os.path.join(out, name + '.onnx_data'))
print(name, 'fp32', len(data) / 1e6, 'packed', len(blob) / 1e6)
