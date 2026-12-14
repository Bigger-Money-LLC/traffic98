# How far does a PTZ camera really land from where it was the first time it showed a view, and does the app's
# paint touch-up follow that (true move) or wander on its own (fit noise)?
# Input: fairwatch/*.jsonl frame lines + fairwatch/frames/*.jpg. Truth = SIFT homography vs the view's first frame.
# Usage: local-work/.venv/Scripts/python.exe ptzrepeat.py [fairwatch dir]
import json, math, sys, glob, os
import cv2, numpy as np

DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), 'fairwatch')
rows = [json.loads(l) for f in glob.glob(os.path.join(DIR, '*.jsonl')) for l in open(f, encoding='utf-8')]
fr = [o for o in rows if o.get('k') == 'frame' and o.get('img')]
sift = cv2.SIFT_create(1500)

def load(o):
    im = cv2.imread(os.path.join(DIR, 'frames', o['img']), cv2.IMREAD_GRAYSCALE)
    m = np.full(im.shape, 255, np.uint8); m[: int(im.shape[0] * 0.14)] = 0   # VDOT banner is static: ignore it
    return im, m

def true_move(a, b):
    (ia, ma), (ib, mb) = load(a), load(b)
    ka, da = sift.detectAndCompute(ia, ma); kb, db = sift.detectAndCompute(ib, mb)
    if da is None or db is None: return None
    mt = [m for m, n in cv2.BFMatcher().knnMatch(da, db, k=2) if m.distance < 0.75 * n.distance]
    if len(mt) < 20: return None
    pa = np.float32([ka[m.queryIdx].pt for m in mt]); pb = np.float32([kb[m.trainIdx].pt for m in mt])
    H, inl = cv2.findHomography(pa, pb, cv2.RANSAC, 2.0)
    if H is None or inl.sum() < 15: return None
    h, w = ia.shape; c = np.float32([[[w / 2, h / 2]]]); d = cv2.perspectiveTransform(c, H)[0, 0] - c[0, 0]
    s = math.sqrt(abs(np.linalg.det(H[:2, :2] / H[2, 2])))
    f = a['cam']['f'] * w / a['W']   # app focal is for the analysis width
    return dict(dx_deg=math.degrees(math.atan(d[0] / f)), dy_deg=math.degrees(math.atan(d[1] / f)), zoom=s, inl=int(inl.sum()))

first, out = {}, []
for o in fr:
    v = o['vid']
    if v not in first: first[v] = o; continue
    a = first[v]; t = true_move(a, o)
    c0, c = a['cam'], o['cam']
    app = dict(dyaw=math.degrees(c['yaw'] - c0['yaw']), dpitch=math.degrees(c['pitch'] - c0['pitch']), zoom=c['f'] / c0['f'])
    out.append((v, o['tag'], t, app))
    ts = f"true pan {t['dx_deg']:+5.2f} tilt {t['dy_deg']:+5.2f} zoom {t['zoom']:.3f} ({t['inl']} inl)" if t else 'true: no match'
    print(f"view {v} {o['tag']:8s} {ts} | app pose drift yaw {app['dyaw']:+5.2f} pitch {app['dpitch']:+5.2f} zoom {app['zoom']:.3f}")
ok = [(t, a) for _, _, t, a in out if t]
if ok:
    tm = sorted(math.hypot(t['dx_deg'], t['dy_deg']) for t, _ in ok); am = sorted(math.hypot(a['dyaw'], a['dpitch']) for _, a in ok)
    print(f"\n{len(ok)} revisits matched. camera true move vs first visit: median {tm[len(tm)//2]:.2f} deg, max {tm[-1]:.2f}")
    print(f"app pose drift vs first visit:                 median {am[len(am)//2]:.2f} deg, max {am[-1]:.2f}")
