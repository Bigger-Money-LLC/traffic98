# benchsnap.py - Dec 17: how far Snap gets on its own, at scale. Runs on Justin's PC (Soap: the aerial photo and the
# matcher model are there). For every job in data/handbench/snapjobs.json (benchsnapjobs.js): load the dawn still,
# fetch the same z19 aerial mosaic the app uses, run snap.run() from a start pose and score the result against his
# hand view (median px at 320x240 over ground points 15-120 m ahead; the benches' usual score).
# Starts: 'pick' = the panel's pick at his pole mark; 'edge' = that pick with its heading fitted from straight edges.
# Fans: plain = Snap as it ships; plus = the wider second try that also tries zoom (the Snap test switch).
# Usage: python benchsnap.py [--limit N] [--only pick-plain,pick-plus,edge-plus,split-plain] [--missing] [--grp hwy|int] [--out NAME]
#   --grp: only that group's views; --out: results go to NAME.json / NAME.txt instead of snap-bench
#   'split' start = the pick with its height by road type (benchhwy.js)
#   --missing: keep the views already in snap-bench.json and run only the ones that were skipped (reasons are listed)
#   -> data/handbench/results/snap-bench.json and snap-bench.txt (also printed)
import base64, io, json, math, os, sys, tempfile, time, urllib.request
import numpy as np
from PIL import Image
R = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, R)
import snap
AERIAL = 'https://vginmaps.vdem.virginia.gov/arcgis/rest/services/VBMP_Imagery/MostRecentImagery_WGS/MapServer/tile/{z}/{y}/{x}'
TILES = os.path.join(tempfile.gettempdir(), 't98tiles'); os.makedirs(TILES, exist_ok=True)
W, H = 320, 240

def tile(z, x, y):
    f = os.path.join(TILES, f'{z}_{x}_{y}.jpg')
    if not os.path.exists(f):   # the tile server drops requests now and then: 3 tries, waiting a bit longer each time
        for k in range(3):
            try:
                req = urllib.request.Request(AERIAL.format(z=z, x=x, y=y), headers={'User-Agent': 'traffic98-bench'})
                with urllib.request.urlopen(req, timeout=30) as r: data = r.read()
                break
            except Exception:
                if k == 2: raise
                time.sleep(2 + 4 * k)
        with open(f, 'wb') as o: o.write(data)
    return Image.open(f).convert('RGB')

def aerial(p, proj):   # the app's aerialFor: z19 mosaic around the pose + pixel -> local metre affine
    z = 19; n = 256 * 2 ** z; Rm = 110 + 30
    lon, lat = p['x'] / proj['kx'] + proj['lon0'], p['y'] / proj['ky'] + proj['lat0']
    gx = (lon + 180) / 360 * n; gy = (1 - math.log(math.tan(lat * math.pi / 180) + 1 / math.cos(lat * math.pi / 180)) / math.pi) / 2 * n
    mpp = 156543.03 * math.cos(lat * math.pi / 180) / 2 ** z; rp = Rm / mpp
    tx0, tx1, ty0, ty1 = int((gx - rp) // 256), int((gx + rp) // 256), int((gy - rp) // 256), int((gy + rp) // 256)
    im = Image.new('RGB', ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256)); got = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            try: im.paste(tile(z, tx, ty), ((tx - tx0) * 256, (ty - ty0) * 256)); got += 1
            except Exception: pass
    if got < 0.7 * (tx1 - tx0 + 1) * (ty1 - ty0 + 1): raise RuntimeError(f'aerial tiles did not load ({got} of {(tx1 - tx0 + 1) * (ty1 - ty0 + 1)})')
    def P(px, py):
        X, Y = tx0 * 256 + px, ty0 * 256 + py
        lo = X / n * 360 - 180; la = math.atan(math.sinh(math.pi * (1 - 2 * Y / n))) * 180 / math.pi
        return (lo - proj['lon0']) * proj['kx'], (la - proj['lat0']) * proj['ky']
    o, ex, ey = P(0, 0), P(im.width, 0), P(0, im.height)
    aff = [(ex[0] - o[0]) / im.width, (ey[0] - o[0]) / im.height, o[0], (ex[1] - o[1]) / im.width, (ey[1] - o[1]) / im.height, o[1]]
    b = io.BytesIO(); im.save(b, 'JPEG', quality=90)
    return 'data:image/jpeg;base64,' + base64.b64encode(b.getvalue()).decode(), aff

def ray(p, u, v):
    cy, sy, cp, sp = math.cos(p['yaw']), math.sin(p['yaw']), math.cos(p['pitch']), math.sin(p['pitch'])
    cr, sr = math.cos(p.get('roll', 0)), math.sin(p.get('roll', 0))
    A, B = (u - W / 2) / p['f'], -(v - H / 2) / p['f']; a, b = cr * A - sr * B, sr * A + cr * B
    dx, dy, dz = cp * cy + a * sy + b * sp * cy, cp * sy - a * cy + b * sp * sy, -sp + b * cp
    if dz > -1e-3: return None
    t = -p['h'] / dz; return p['x'] + t * dx, p['y'] + t * dy, t * math.sqrt(dx * dx + dy * dy + dz * dz)

def px_err(hp, sp):   # the benches' score: median px between where the hand view and the result put ground points
    e = []
    for u in range(16, W, 32):
        for v in range(40, H, 20):
            r = ray(hp, u, v)
            if not r or r[2] < 15 or r[2] > 120: continue
            q = snap.proj(sp, W, H, np.array([r[0]]), np.array([r[1]]))
            qu, qv = float(q[0][0]), float(q[1][0])
            e.append(min(400, math.hypot(qu - u, qv - v)) if math.isfinite(qu) and math.isfinite(qv) else 400)
    e.sort(); return e[len(e) // 2] if e else None

def main():
    a = sys.argv[1:]
    lim = int(a[a.index('--limit') + 1]) if '--limit' in a else None
    only = a[a.index('--only') + 1].split(',') if '--only' in a else ['pick-plain', 'pick-plus', 'edge-plus']
    grp = a[a.index('--grp') + 1] if '--grp' in a else None
    base = a[a.index('--out') + 1] if '--out' in a else 'snap-bench'
    jobs = [j for j in json.load(open(os.path.join(R, 'data', 'handbench', 'snapjobs.json')))['jobs'] if not grp or j['grp'] == grp][:lim]
    RJ = os.path.join(R, 'data', 'handbench', 'results', base + '.json')
    out = []
    if '--missing' in a and os.path.exists(RJ):   # keep the views that already ran; run only the ones skipped last time
        out = [r for r in json.load(open(RJ)) if not r.get('skipped')]
        done = {r['name'] for r in out}; jobs = [j for j in jobs if j['name'] not in done]
        print(f"{len(out)} views already done; running the {len(jobs)} that were skipped", flush=True)
    for i, j in enumerate(jobs):
        try:
            rgba = np.asarray(Image.open(os.path.join(R, j['still'])).convert('RGBA').resize((W, H)), np.uint8)
            fr = base64.b64encode(rgba.tobytes()).decode()
            aer, aff = aerial(j['pick'], j['proj'])
        except Exception as e:
            print(f"[{i + 1}/{len(jobs)}] {j['name']}: skipped ({e})", flush=True)
            out.append({'name': j['name'], 'grp': j['grp'], 'skipped': f'{type(e).__name__}: {e}'}); json.dump(out, open(RJ, 'w')); continue
        row = {'name': j['name'], 'grp': j['grp'], 'start': {}, 'snap': {}}
        for v in only:
            st, fan = v.split('-')
            p0 = j[st]; row['start'][st] = px_err(j['hand'], p0)
            t = time.time()
            try: r = snap.run({'W': W, 'H': H, 'top': j['top'], 'frames': [fr], 'aerial': aer, 'aff': aff, 'p': p0, 'plus': fan == 'plus'})
            except Exception as e: r = {'ok': False, 'error': str(e)}
            row['snap'][v] = {'ok': bool(r.get('ok')), 'inliers': r.get('inliers'), 'px': px_err(j['hand'], r['p']) if r.get('p') else None, 's': round(time.time() - t, 1)}
        out.append(row)
        print(f"[{i + 1}/{len(jobs)}] {j['name']}: start {row['start']} -> " + ', '.join(f"{k} {v['px'] and round(v['px'])} px ({v['inliers']} pts{', kept' if v['ok'] else ''})" for k, v in row['snap'].items()), flush=True)
        json.dump(out, open(RJ, 'w'))
    lines = []
    def med(x):
        x = sorted(v for v in x if v is not None); return x[len(x) // 2] if x else float('nan')
    def pct(x, t): return f"{round(100 * sum(1 for v in x if v is not None and v <= t) / max(1, len(x)))}%"
    sk = [r for r in out if r.get('skipped')]; out = [r for r in out if not r.get('skipped')]
    for g in ('all', 'int', 'hwy'):
        s = [r for r in out if g == 'all' or r['grp'] == g]
        if not s: continue
        lines.append(f"[{g}] {len(s)} views")
        for st in ('pick', 'edge', 'split'):
            x = [r['start'].get(st) for r in s if st in r['start']]
            if x: lines.append(f"  start {st:5s}        median {med(x):4.0f} px; within 20 px {pct(x, 20)}; within 40 px {pct(x, 40)}")
        for v in only:
            # Snap's answer only where it says it is sure (ok); otherwise the start stays, as in the app
            x = [(r['snap'][v]['px'] if r['snap'][v]['ok'] else r['start'][v.split('-')[0]]) for r in s if v in r['snap']]
            k = sum(1 for r in s if v in r['snap'] and r['snap'][v]['ok']); tt = med([r['snap'][v]['s'] for r in s if v in r['snap']])
            lines.append(f"  snap {v:11s}  median {med(x):4.0f} px; within 20 px {pct(x, 20)}; within 40 px {pct(x, 40)}; sure on {k}/{len(x)}; {tt:.0f} s each")
    if sk:
        lines.append(f"[skipped] {len(sk)} views")
        for r in sk: lines.append(f"  {r['name']} ({r['grp']}): {r['skipped'][:160]}")
    txt = '\n'.join(lines); print('\n' + txt)
    open(os.path.join(R, 'data', 'handbench', 'results', base + '.txt'), 'w').write(txt + '\n')

if __name__ == '__main__': main()
