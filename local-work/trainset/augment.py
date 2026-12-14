# Multiply confirmed frames into exact extra samples (PTZ-Calib idea).
# A pan / tilt / roll / zoom about the camera's own centre is a pure image homography, so each confirmed frame can be
# re-rendered as if the camera were aimed slightly differently, and the new pose is the exact label for it.
# H is solved numerically from cam_proj itself (same convention as autocal.js camProj), so no sign guessing; every
# sample is checked by re-projecting road points through both routes (old pose then H, vs new pose) and must agree.
# Only digital zoom-in is used, and a sample is kept only if >= 99.5 % of the new picture comes from real pixels.
# Run from traffic98/:  local-work/.venv/Scripts/python.exe local-work/trainset/augment.py [per_frame=8]
# Out: trainset/aug/*.jpg (git-ignored), aug.jsonl (one line per sample, incl. the original frames as k=0),
#      splits.json (train/test by CAMERA, so test cameras are never seen in training).
import hashlib, json, math, os, random, sys
import numpy as np, cv2
sys.argv += []
OUT = os.path.dirname(os.path.abspath(__file__))
os.makedirs(os.path.join(OUT, 'aug'), exist_ok=True)
from roads import cam_proj  # noqa: E402  (roads.py guards its main work below)
K = int(sys.argv[1]) if len(sys.argv) > 1 else 8
rng = random.Random(7)

def pose_dirs(p):
    cy, sy, cp, sp = math.cos(p['yaw']), math.sin(p['yaw']), math.cos(p['pitch']), math.sin(p['pitch'])
    return np.array([cp * cy, cp * sy, -sp])

def homography(a, b, W, H):
    """image of pose a -> image of pose b (same centre). Solved from >= 60 shared 3D points."""
    d = pose_dirs(a); src, dst = [], []
    for _ in range(400):
        v = d + np.array([rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-0.8, 0.8)])
        X = np.array([0.0, 0.0, a['h']]) + v / np.linalg.norm(v) * 60
        q1 = cam_proj(a, W, H, *X); q2 = cam_proj(b, W, H, *X)
        if q1 and q2 and -W < q1[0] < 2 * W and -H < q1[1] < 2 * H: src.append(q1); dst.append(q2)
    Hm, _ = cv2.findHomography(np.float32(src), np.float32(dst), 0)
    return Hm, np.float32(src), np.float32(dst)

# ---- overlay removal (banner, 511/VDOT logos, compass letters) ----
# Source frame: overlay areas are inpainted BEFORE warping, so a warped variant carries plausible scenery there, not a
# banner whose size/position would give away the zoom. Then ONE fixed mask is blanked on every image (k0 included),
# so the model never sees those areas at all. Residual: the inpainted smear can poke out below the fixed mask on
# strong zoom-ins; variants where >2 % of the visible (unmasked) picture is smear are dropped.
def banner_rows(im):
    g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32); H, W = g.shape; top = round(H * 0.1)
    for y in range(2, int(H * 0.3)):
        if (np.abs(g[y + 1] - g[y - 1]) > 20).sum() > 0.75 * W: top = max(top, y + 3)
    return top
def overlay_mask(W, H, top):
    m = np.zeros((H, W), np.uint8); m[:top] = 255
    cw, ch = int(W * 0.12), int(H * 0.14)
    m[:top + ch, :cw] = 255                       # 511 logo hangs below the banner, top-left
    m[H - ch:, :cw] = 255; m[H - ch:, W - cw:] = 255  # compass letters / VDOT bug, bottom corners
    m[top:top + ch // 2, W - cw:] = 255           # right end of banner text
    return m
FIXED_TOP = 0.13   # fraction of height; set from the data below (max banner + margin)

split_cam = lambda name: 'test' if int(hashlib.md5(name.encode()).hexdigest(), 16) % 5 == 0 else 'train'
R = [json.loads(l) for l in open(os.path.join(OUT, 'manifest.jsonl'), encoding='utf-8')]
recs, worst, kept, tried, dropped_leak = [], 0.0, 0, 0, [0]
for r in R:
    good = [f for f in r['frames'] if f.get('moved') is False]
    if not good: continue
    lab = r['label']; W, H = lab['W'], lab['H']
    p0 = {k: lab[k] for k in ('h', 'yaw', 'pitch', 'roll', 'f')}; p0.update(x=0.0, y=0.0)
    base = {'cam': r['cam'], 'view': r['view'], 'split': split_cam(r['cam']), 'lat': lab['lat'], 'lon': lab['lon'], 'W': W, 'H': H}
    for f in good:
        im = cv2.imread(os.path.join(OUT, f['path']))
        if im is None: continue
        im = cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA)
        src_m = overlay_mask(W, H, banner_rows(im))
        im = cv2.inpaint(im, src_m, 5, cv2.INPAINT_TELEA)
        fix_m = overlay_mask(W, H, max(round(H * FIXED_TOP), banner_rows(im)))
        blank = lambda x: np.where(fix_m[..., None] > 0, np.uint8(110), x)
        stem = os.path.splitext(os.path.basename(f['path']))[0] + f'__v{r["view"]}'
        cv2.imwrite(os.path.join(OUT, 'aug', stem + '_k0.jpg'), blank(im), [cv2.IMWRITE_JPEG_QUALITY, 92])
        recs.append({**base, 'cond': f.get('cond'), 'img': f'aug/{stem}_k0.jpg', 'src': f['path'], 'k': 0, 'pose': {k: p0[k] for k in ('h', 'yaw', 'pitch', 'roll', 'f')}, 'delta': None})
        hf = math.atan(W / 2 / p0['f']); vf = math.atan(H / 2 / p0['f'])
        n = 0
        for _ in range(K * 6):
            if n >= K: break
            tried += 1
            s = rng.uniform(1.15, 1.8)                       # zoom-in factor
            room_h, room_v = hf - math.atan(math.tan(hf) / s), vf - math.atan(math.tan(vf) / s)
            dyaw, dpit, drol = rng.uniform(-1, 1) * room_h * 0.9, rng.uniform(-1, 1) * room_v * 0.9, math.radians(rng.uniform(-3, 3))
            p1 = {**p0, 'yaw': p0['yaw'] + dyaw, 'pitch': p0['pitch'] + dpit, 'roll': (p0['roll'] or 0) + drol, 'f': p0['f'] * s}
            Hm, a, b = homography(p0, p1, W, H)
            if Hm is None: continue
            err = float(np.abs(cv2.perspectiveTransform(a[None], Hm)[0] - b).max())   # both routes must agree
            cover = cv2.warpPerspective(np.ones((H, W), np.uint8), Hm, (W, H)).mean()
            if err > 0.05 or cover < 0.995: continue
            smear = cv2.warpPerspective(src_m, Hm, (W, H), flags=cv2.INTER_NEAREST)
            vis = fix_m == 0; leak = float((smear[vis] > 0).mean())
            if leak > 0.02: dropped_leak[0] += 1; continue
            worst = max(worst, err)
            out = blank(cv2.warpPerspective(im, Hm, (W, H), flags=cv2.INTER_LINEAR))
            name = f'aug/{stem}_k{n + 1}.jpg'; cv2.imwrite(os.path.join(OUT, name), out, [cv2.IMWRITE_JPEG_QUALITY, 92])
            recs.append({**base, 'cond': f.get('cond'), 'img': name, 'src': f['path'], 'k': n + 1, 'pose': {k: p1[k] for k in ('h', 'yaw', 'pitch', 'roll', 'f')},
                         'delta': {'yaw_deg': round(math.degrees(dyaw), 2), 'pitch_deg': round(math.degrees(dpit), 2), 'roll_deg': round(math.degrees(drol), 2), 'zoom': round(s, 3)}})
            n += 1; kept += 1
with open(os.path.join(OUT, 'aug.jsonl'), 'w', encoding='utf-8') as fh:
    for x in recs: fh.write(json.dumps(x) + '\n')
cams = sorted({x['cam'] for x in recs})
sp = {c: split_cam(c) for c in cams}; json.dump(sp, open(os.path.join(OUT, 'splits.json'), 'w'), indent=1)
by = lambda s: [x for x in recs if x['split'] == s]
print(f'dropped for banner smear: {dropped_leak[0]}')
print(f'originals {sum(1 for x in recs if x["k"] == 0)}, variants {kept} (of {tried} tried), worst route mismatch {worst:.4f} px')
print(f'train: {len(by("train"))} samples / {sum(1 for c in sp.values() if c == "train")} cams;  test: {len(by("test"))} samples / {sum(1 for c in sp.values() if c == "test")} cams')
