# Can a PTZ move be followed frame by frame? Decode a recorded feed, find the moves, chain frame-to-frame
# homographies through each move, and check the chain against a direct match of the frames either side (when they
# overlap) - and, for A->B->A trips, whether the chain closes back to identity.
# Usage: .venv python ptzfollow.py file.ts
import sys, math, cv2, numpy as np

cap = cv2.VideoCapture(sys.argv[1]); F = []
while True:
    ok, im = cap.read()
    if not ok: break
    F.append(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY))
H0, W0 = F[0].shape; top = int(H0 * 0.14); print(len(F), 'frames', W0, H0, f'{len(F)/15:.0f} s')
mask = np.full((H0, W0), 255, np.uint8); mask[:top] = 0
sift = cv2.SIFT_create(800); bf = cv2.BFMatcher()
feat = {}
def kd(i):
    if i not in feat: feat[i] = sift.detectAndCompute(F[i], mask)
    return feat[i]
def hom(i, j):
    (ka, da), (kb, db) = kd(i), kd(j)
    if da is None or db is None or len(da) < 8 or len(db) < 8: return None, 0
    mt = [m for m, n in (p for p in bf.knnMatch(da, db, k=2) if len(p) == 2) if m.distance < 0.75 * n.distance]
    if len(mt) < 12: return None, 0
    pa = np.float32([ka[m.queryIdx].pt for m in mt]); pb = np.float32([kb[m.trainIdx].pt for m in mt])
    H, inl = cv2.findHomography(pa, pb, cv2.RANSAC, 2.0)
    return (H, int(inl.sum())) if H is not None else (None, 0)

# motion per frame: mean abs diff of downsampled frames (traffic is small, a pan changes everything)
small = [cv2.resize(f[top:], (88, 50)).astype(np.float32) for f in F]
d = np.array([0] + [np.abs(small[i] - small[i - 1]).mean() for i in range(1, len(F))])
dup = (d < 0.3)   # repeated frames
mv = d > 6
segs, i = [], 0
while i < len(F):
    if mv[i]:
        j = i
        while j + 1 < len(F) and (mv[j + 1] or (j + 15 < len(F) and mv[j + 1:j + 16].any())): j += 1
        segs.append((i, j)); i = j + 1
    else: i += 1
print('moves:', [(a / 15, round((b - a + 1) / 15, 1)) for a, b in segs])
for a, b in segs:
    s, e = max(0, a - 8), min(len(F) - 1, b + 15)
    Hc, weak, n = np.eye(3), [], 0
    for k in range(s, e):
        if dup[k + 1]: continue
        H, inl = hom(k, k + 1) if True else None
        # skip frames that don't match their neighbour: link over them
        kk = k
        if H is None or inl < 15: weak.append((k + 1 - s, inl)); continue
        Hc = H @ Hc; n += 1
    Hd, ind = hom(s, e)
    cen = np.float32([[[W0 / 2, H0 / 2]]])
    pc = cv2.perspectiveTransform(cen, Hc / Hc[2, 2])[0, 0] - cen[0, 0]
    sc = math.sqrt(abs(np.linalg.det((Hc / Hc[2, 2])[:2, :2])))
    msg = f'move at {a/15:5.1f}s {(b-a+1)/15:4.1f}s: chain {n} links, {len(weak)} broken; chain shift ({pc[0]:+.0f},{pc[1]:+.0f}) px zoom {sc:.2f}'
    if Hd is not None and ind >= 20:
        pd = cv2.perspectiveTransform(cen, Hd / Hd[2, 2])[0, 0] - cen[0, 0]
        msg += f' | direct ({pd[0]:+.0f},{pd[1]:+.0f}) {ind} inl -> err {math.hypot(*(pc - pd)):.1f} px'
    else: msg += ' | direct: no overlap'
    print(msg, ' broken at', weak[:6])
