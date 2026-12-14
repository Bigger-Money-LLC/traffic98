# Daylight clips for the Arlington hand-set cams + "still the same view?" check against the still saved with the hand cal.
# -> arl/day/<cam>.npy (gray 320x240, 40 s @15 fps) and arl/day/same.json {cam: inliers, shift px}
# Run from calbench/: ../.venv/Scripts/python.exe dayclips.py
import glob, json, os, subprocess, base64, math
from concurrent.futures import ThreadPoolExecutor
import numpy as np, cv2
FF = glob.glob(os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-*/bin/ffmpeg.exe'))[0]
os.makedirs('arl/day', exist_ok=True)
sift = cv2.SIFT_create(1000); bf = cv2.BFMatcher()

def same(a, b, top):
    m = np.full(a.shape, 255, np.uint8); m[:top + 4] = 0
    ka, da = sift.detectAndCompute(a, m); kb, db = sift.detectAndCompute(b, m)
    if da is None or db is None: return 0, 999
    mt = [x for x, y in (p for p in bf.knnMatch(da, db, k=2) if len(p) == 2) if x.distance < 0.75 * y.distance]
    if len(mt) < 10: return len(mt), 999
    pa = np.float32([ka[x.queryIdx].pt for x in mt]); pb = np.float32([kb[x.trainIdx].pt for x in mt])
    H, inl = cv2.findHomography(pa, pb, cv2.RANSAC, 3.0)
    if H is None: return 0, 999
    c = cv2.perspectiveTransform(np.float32([[[160, 120]]]), H)[0, 0]
    return int(inl.sum()), float(math.hypot(c[0] - 160, c[1] - 120))

def grab(f):
    b = os.path.basename(f)[:-5]; d = json.load(open(f)); mp4 = f'arl/day/{b}.mp4'
    if not d.get('stream'): return b, None
    if not os.path.exists(mp4) or os.path.getsize(mp4) < 50000:
        subprocess.run([FF, '-v', 'error', '-y', '-t', '40', '-i', d['stream'], '-c', 'copy', mp4], timeout=120)
    if not os.path.exists(mp4): return b, None
    raw = subprocess.run([FF, '-v', 'error', '-i', mp4, '-vf', 'scale=320:240', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], capture_output=True).stdout
    F = np.frombuffer(raw, np.uint8).reshape(-1, 240, 320); np.save(f'arl/day/{b}.npy', F)
    st = cv2.imdecode(np.frombuffer(base64.b64decode(d['still'].split(',', 1)[1]), np.uint8), cv2.IMREAD_GRAYSCALE)
    st = cv2.resize(st, (320, 240))
    return b, same(st, F[len(F) // 2], int(d.get('top') or 12))

out = {}
with ThreadPoolExecutor(4) as ex:
    for b, r in ex.map(grab, sorted(glob.glob('arl/data/*.json'))):
        out[b] = r; print(f'{b[:40]:41s}', r, flush=True)
json.dump(out, open('arl/day/same.json', 'w'), indent=0)
