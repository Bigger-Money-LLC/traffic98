# Training set v1 for our own camera-calibration model (Justin's plan, 2026-12-14).
# One sample = a live picture from a camera Justin hand-set (and did NOT switch Off) + his hand pose as the label.
# PTZ heads wander off the view he set, so every grabbed frame is checked against the view's saved edge thumbnail
# (same test the app's PTZ move check uses, linecal.js thumbCompare/moveCheck); only matching frames are usable.
#
# Run from traffic98/:  local-work/.venv/Scripts/python.exe local-work/trainset/build.py [--missing] [name-filter]
#   --missing: only cameras with a view that has no matching frame yet (re-run later: PTZ heads return to presets)
# Every run is kept: clips/<cam>__<run>.mp4, frames/<cam>__<run>_tNN.jpg, runs/<run>.jsonl. manifest.jsonl = all runs
# merged per view (frames from every run, status from the best run) + SUMMARY.md.
# Pose convention (twinui.js camHi): yaw rad from +x (east) counter-clockwise, pitch rad DOWN from horizontal,
# roll rad, f px at the view's W x H, h m above ground, lat/lon = camera spot.
import glob, json, math, os, re, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np, cv2
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cond import cond_tag   # light / rain / wet / brightness per frame (see cond.py)

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'local-work', 'trainset')
FF = glob.glob(os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-*/bin/ffmpeg.exe'))[0]
CLIP_S, FRAME_TS = 20, [0, 5, 10, 15, 19]
MISSING = '--missing' in sys.argv
RUN = time.strftime('%m%d_%H%M')
FILT = [a for a in sys.argv[1:] if not a.startswith('--')]
for d in ('clips', 'frames', 'runs'): os.makedirs(os.path.join(OUT, d), exist_ok=True)
fn = lambda n: re.sub(r'[^A-Za-z0-9]', '_', n)

# ---- thumbnails: exact port of linecal.js thumbOf / thumbCompare / moveCheck (TH 64x48) ----
TW, TH = 64, 48
def thumb_of(bgr, top_px=None):
    H, W = bgr.shape[:2]; top_px = round(H * 0.1) if top_px is None else top_px
    g = 0.3 * bgr[..., 2] + 0.59 * bgr[..., 1] + 0.11 * bgr[..., 0]
    sx, sy = W / TW, H / TH; t = np.zeros((TH, TW), np.float32)
    for y in range(TH):
        for x in range(TW):
            blk = g[math.floor(y * sy):math.floor((y + 1) * sy), math.floor(x * sx):math.floor((x + 1) * sx)]
            t[y, x] = blk.mean() if blk.size else 0
    e = np.zeros_like(t)
    gx = t[:-2, 2:] + 2 * t[1:-1, 2:] + t[2:, 2:] - t[:-2, :-2] - 2 * t[1:-1, :-2] - t[2:, :-2]
    gy = t[2:, :-2] + 2 * t[2:, 1:-1] + t[2:, 2:] - t[:-2, :-2] - 2 * t[:-2, 1:-1] - t[:-2, 2:]
    e[1:-1, 1:-1] = np.hypot(gx, gy) / 4
    e[:min(TH, math.ceil(top_px / H * TH) + 1)] = 0
    return e
def banner_top(bgr):
    H, W = bgr.shape[:2]; g = 0.3 * bgr[..., 2] + 0.59 * bgr[..., 1] + 0.11 * bgr[..., 0]; top = round(H * 0.1)
    for y in range(2, math.ceil(H * 0.3)):
        if y + 1 >= H: break
        if (np.abs(g[y + 1] - g[y - 1]) > 20).sum() > 0.75 * W: top = max(top, y + 3)
    return top
def unpack(s):
    import base64; return np.frombuffer(base64.b64decode(s), np.uint8).astype(np.float32).reshape(TH, TW)
def compare(a, b, ms=4):
    top = math.ceil(TH * 0.1) + ms
    def ncc(dx, dy):
        p = a[top:TH - ms, ms:TW - ms]; q = b[top + dy:TH - ms + dy, ms + dx:TW - ms + dx]
        p = p - p.mean(); q = q - q.mean(); d = math.sqrt((p * p).sum() * (q * q).sum())
        return float((p * q).sum() / d) if d > 1e-6 else 0.0
    best, bx, by = -1, 0, 0
    for dy in range(-ms, ms + 1):
        for dx in range(-ms, ms + 1):
            c = ncc(dx, dy)
            if c > best: best, bx, by = c, dx, dy
    return {'same': ncc(0, 0), 'best': best, 'dx': bx, 'dy': by}
def move_check(ref, cur, base=1):
    c = compare(ref, cur); shifted = (c['dx'] or c['dy']) and c['best'] > c['same'] + 0.08
    return {'moved': bool(shifted or c['same'] < min(0.6 * base, 0.3)), **c}

# ---- cameras ----
C = json.load(open(os.path.join(ROOT, 'sandbox', 'data', 'shared-calib.json'), encoding='utf-8'))['cams']
def walk(o):
    if isinstance(o, dict):
        if ('n' in o or 'name' in o) and ('v' in o or 'streamUrl' in o): yield o
        for v in o.values(): yield from walk(v)
    elif isinstance(o, list):
        for v in o: yield from walk(v)
CACHE = list(walk(json.load(open(os.path.join(ROOT, 'sandbox', 'data', 'camcache.json'), encoding='utf-8'))))
def stream_for(name, lat, lon):
    cand = [c for c in CACHE if (c.get('n') or c.get('name')) == name] or [c for c in CACHE if fn(c.get('n') or c.get('name') or '') == fn(name)]
    if not cand: return None
    c = min(cand, key=lambda c: math.hypot(c.get('lo', c.get('lon', 0)) - lon, c.get('la', c.get('lat', 0)) - lat))
    return c.get('v') or c.get('streamUrl'), c.get('la', c.get('lat')), c.get('lo', c.get('lon'))

def load_runs():
    out = []
    for f in sorted(glob.glob(os.path.join(OUT, 'runs', '*.jsonl'))): out += [json.loads(l) for l in open(f, encoding='utf-8')]
    return out
DONE = {}
for r in load_runs(): DONE[(r['cam'], r['view'])] = DONE.get((r['cam'], r['view'])) or r['status'] in ('match', 'partial')
jobs = []
for name, x in sorted(C.items()):
    if x.get('op') == 0: continue
    views = [(i, v) for i, v in enumerate(x.get('views') or []) if v.get('manual') and v.get('cam') and v.get('W')]
    if not views or (FILT and not any(f.lower() in name.lower() for f in FILT)): continue
    if MISSING and all(DONE.get((name, i)) for i, _ in views): continue
    c0 = views[0][1]['cam']; jobs.append((name, x, views, stream_for(name, c0['lat'], c0['lon'])))

def grab(job):
    name, x, views, st = job; b = fn(name); clip = os.path.join(OUT, 'clips', f'{b}__{RUN}.mp4')
    if not st or not st[0]: return name, None, 'no stream url'
    if True:
        t_grab = time.time()
        try: subprocess.run([FF, '-v', 'error', '-y', '-t', str(CLIP_S), '-i', st[0], '-c', 'copy', clip], timeout=90)
        except Exception as e: return name, None, 'ffmpeg ' + str(e)[:60]
    if not os.path.exists(clip) or os.path.getsize(clip) < 30000: return name, None, 'no clip (stream down?)'
    cap = cv2.VideoCapture(clip); frames = []
    for t in FRAME_TS:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000); ok, im = cap.read()
        if ok: frames.append((t, im, t_grab + t))
    cap.release()
    if not frames: return name, None, 'clip undecodable'
    out = []
    for t, im, ts in frames:
        p = os.path.join(OUT, 'frames', f'{b}__{RUN}_t{t:02d}.jpg'); cv2.imwrite(p, im, [cv2.IMWRITE_JPEG_QUALITY, 92]); out.append((t, p, im, ts))
    return name, (st, out), None

def to_rec(name, x, views, st, frames):
    recs = []
    for vi, v in views:
        cam = v['cam']; W, H = v['W'], v['H']
        lat0, lon0 = (st[1], st[2]) if st and st[1] is not None else (None, None)
        off = math.hypot((cam['lon'] - lon0) * 111320 * math.cos(math.radians(cam['lat'])), (cam['lat'] - lat0) * 110540) if lat0 is not None else None
        r = {'cam': name, 'view': vi, 'run': RUN, 'current': vi == x.get('vi'), 'views_total': len(x.get('views') or []),
             'label': {**{k: cam[k] for k in ('lat', 'lon', 'h', 'yaw', 'pitch', 'roll', 'f') if k in cam}, 'W': W, 'H': H,
                       'hfov_deg': round(2 * math.degrees(math.atan(W / 2 / cam['f'])), 2), 'at_old_zoom_cap': abs(2 * math.degrees(math.atan(W / 2 / cam['f'])) - 100) < 0.5},
             'catalog': {'lat': lat0, 'lon': lon0}, 'pos_offset_m': round(off, 1) if off is not None else None,
             'trim': bool(x.get('trim')), 'saved_t': v.get('t'), 'has_thumb': bool(v.get('thumb')), 'base': v.get('base'), 'frames': []}
        ref = unpack(v['thumb']) if v.get('thumb') else None
        for t, p, im, ts in frames or []:
            im2 = cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA) if im.shape[1] != W else im
            f = {'t': t, 'path': os.path.relpath(p, OUT).replace('\\', '/'), 'native': [im.shape[1], im.shape[0]],
                 'cond': cond_tag(cam['lat'], cam['lon'], ts, im2, banner_top(im2))}
            if ref is not None:
                m = move_check(ref, thumb_of(im2, banner_top(im2)), v.get('base') or 1)
                f.update(match=round(m['same'], 3), moved=m['moved'], shift=[m['dx'], m['dy']])
            r['frames'].append(f)
        fr = [f for f in r['frames'] if 'moved' in f]
        r['status'] = ('no_frames' if not r['frames'] else 'unverified' if not fr else
                       'match' if all(not f['moved'] for f in fr) else 'partial' if any(not f['moved'] for f in fr) else 'moved')
        recs.append(r)
    return recs

t0 = time.time(); recs, errs = [], []
with ThreadPoolExecutor(4) as ex:
    for (name, x, views, st), (_, res, err) in zip(jobs, ex.map(grab, jobs)):
        if err: errs.append((name, err))
        recs += to_rec(name, x, views, res[0] if res else st, res[1] if res else None)
        print(name, err or recs[-1]['status'], flush=True)
with open(os.path.join(OUT, 'runs', RUN + '.jsonl'), 'w', encoding='utf-8') as fh:
    for r in recs: fh.write(json.dumps(r) + '\n')
# merge every run per (cam, view): all frames kept (each tagged with its run), status = best over runs
RANK = {'match': 4, 'partial': 3, 'unverified': 2, 'moved': 1, 'no_frames': 0}
M = {}
for r in load_runs():
    k = (r['cam'], r['view']); fr = [{**f, 'run': r['run']} for f in r['frames']]
    if k not in M or RANK[r['status']] > RANK[M[k]['status']]: M[k] = {**r, 'frames': fr + (M[k]['frames'] if k in M else []), 'runs': (M[k]['runs'] if k in M else []) + [r['run']]}
    else: M[k]['frames'] += fr; M[k]['runs'].append(r['run'])
recs = [M[k] for k in sorted(M)]
for r in recs: r['usable_frames'] = sum(1 for f in r['frames'] if f.get('moved') is False)
with open(os.path.join(OUT, 'manifest.jsonl'), 'w', encoding='utf-8') as fh:
    for r in recs: fh.write(json.dumps(r) + '\n')
from collections import Counter
cnt = Counter(r['status'] for r in recs)
use = [r for r in recs if r['status'] in ('match', 'partial')]
md = [f'# Training set v1 — merged {time.strftime("%Y-%m-%d %H:%M")} (last run {RUN}: {len(jobs)} cams, {time.time() - t0:.0f} s)', '',
      f'Views: {len(recs)} hand-set views from {len({r["cam"] for r in recs})} cameras (Off excluded). Runs: {len(glob.glob(os.path.join(OUT, "runs", "*.jsonl")))}.', '',
      '| status | views | meaning |', '|---|---|---|',
      f'| match | {cnt["match"]} | every grabbed frame matches the saved view: usable now |',
      f'| partial | {cnt["partial"]} | some frames match (camera moved during the clip): use the matching frames |',
      f'| moved | {cnt["moved"]} | camera is pointing somewhere else now: re-grab later (PTZ returns to presets) |',
      f'| unverified | {cnt["unverified"]} | no saved thumbnail to check against |',
      f'| no_frames | {cnt["no_frames"]} | stream down / no URL |', '',
      f'Usable: **{len(use)} views** from {len({r["cam"] for r in use})} cameras, {sum(r["usable_frames"] for r in use)} matching frames.', '']
CK = lambda f: (f.get('cond') or {}).get('light', '?') + ('/' + (f['cond'].get('precip') or '?') if f.get('cond') else '')
byc = Counter(CK(f) for r in recs for f in r['frames']); okc = Counter(CK(f) for r in recs for f in r['frames'] if f.get('moved') is False)
md += ['## Frames by conditions', '', 'light/precip from sun height + Open-Meteo at grab time (cond.py). A dark or rainy frame failing the',
       'move check against a daytime thumbnail is rejected, not mislabeled, so a low pass rate there costs frames, not accuracy.', '',
       '| conditions | frames | pass move check |', '|---|---|---|'] + [f'| {k} | {byc[k]} | {okc[k]} |' for k in sorted(byc)] + ['']
if errs: md += ['## Grab errors', ''] + [f'- {n}: {e}' for n, e in errs]
open(os.path.join(OUT, 'SUMMARY.md'), 'w', encoding='utf-8').write('\n'.join(md) + '\n')
print('\n'.join(md))
