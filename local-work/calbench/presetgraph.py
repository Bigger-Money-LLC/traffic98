# Preset graph of a touring PTZ camera: cluster the steady stretches of a recording into presets, then match every
# preset against every other (SIFT homography). Overlapping presets can hand an exact aim to each other.
# Usage: .venv python presetgraph.py file.ts
import sys, cv2, numpy as np, itertools, math

cap = cv2.VideoCapture(sys.argv[1]); F = []
while True:
    ok, im = cap.read()
    if not ok: break
    F.append(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY))
H0, W0 = F[0].shape; top = int(H0 * 0.14)
mask = np.full((H0, W0), 255, np.uint8); mask[:top] = 0
small = [cv2.resize(f[top:], (88, 50)).astype(np.float32) for f in F]
d = np.array([0] + [np.abs(small[i] - small[i - 1]).mean() for i in range(1, len(F))])
# steady stretches >= 3 s; one representative frame from the middle
st, i = [], 0
while i < len(F):
    j = i
    while j + 1 < len(F) and d[j + 1] < 6: j += 1
    if j - i >= 45: st.append((i + j) // 2)
    i = j + 1
sift = cv2.SIFT_create(1500); bf = cv2.BFMatcher()
K = [sift.detectAndCompute(F[k], mask) for k in st]
def hom(a, b):
    (ka, da), (kb, db) = K[a], K[b]
    if da is None or db is None: return None, 0
    mt = [m for m, n in (p for p in bf.knnMatch(da, db, k=2) if len(p) == 2) if m.distance < 0.75 * n.distance]
    if len(mt) < 12: return None, 0
    pa = np.float32([ka[m.queryIdx].pt for m in mt]); pb = np.float32([kb[m.trainIdx].pt for m in mt])
    Hm, inl = cv2.findHomography(pa, pb, cv2.RANSAC, 2.0)
    return (Hm, int(inl.sum())) if Hm is not None else (None, 0)
# cluster: same preset = near-identity match
lab = [-1] * len(st); P = []
for a in range(len(st)):
    for p, rep in enumerate(P):
        Hm, n = hom(rep, a)
        if Hm is not None and n >= 40:
            c = cv2.perspectiveTransform(np.float32([[[W0 / 2, H0 / 2]]]), Hm)[0, 0]
            if math.hypot(c[0] - W0 / 2, c[1] - H0 / 2) < 4: lab[a] = p; break
    if lab[a] < 0: lab[a] = len(P); P.append(a)
print(len(st), 'steady stretches ->', len(P), 'presets; tour:', ''.join(chr(65 + l) for l in lab))
for a, b in itertools.combinations(range(len(P)), 2):
    Hm, n = hom(P[a], P[b])
    if Hm is not None and n >= 20:
        s = math.sqrt(abs(np.linalg.det((Hm / Hm[2, 2])[:2, :2])))
        print(f'  {chr(65+a)}-{chr(65+b)}: {n} inliers, zoom x{s:.2f}')
for p, k in enumerate(P): cv2.imwrite(f'ptzrec/preset_{chr(65+p)}.png', F[st[k]])
