# movebench_prep.py - decode the bundled bench frames (sandbox/data/bench-*.json, PNG data URIs) to raw RGBA 320x240
# files for movebench.js. Output: local-work/calbench/clips/movebench/ (git-ignored).   python3 movebench_prep.py
import json, base64, io, os
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__)); out = os.path.join(here, 'clips', 'movebench'); os.makedirs(out, exist_ok=True)
names = []
for f, tag in [('bench-fairfax-day-8f.json', 'fairfax'), ('bench-bridge-day.json', 'bridge'), ('bench-fairfax-day.json', 'fairfax2')]:
    d = json.load(open(os.path.join(here, '..', '..', 'sandbox', 'data', f)))
    for i, s in enumerate(d['frames'][:12]):
        im = Image.open(io.BytesIO(base64.b64decode(s.split(',', 1)[1]))).convert('RGBA').resize((320, 240))
        n = f'{tag}_{i}.raw'; open(os.path.join(out, n), 'wb').write(im.tobytes()); names.append(n)
json.dump(names, open(os.path.join(out, 'list.json'), 'w')); print(len(names), 'frames')
