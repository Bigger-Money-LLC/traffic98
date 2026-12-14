import json, math, sys, time
F = 'data/shared-calib.json'
raw = open(F, encoding='utf-8').read(); D = json.loads(raw); J = D['cams']
C = json.load(open('data/camcache.json', encoding='utf-8'))['cams']
P = [(c['lo'], c['la']) for c in C if c.get('lo') is not None and c.get('la') is not None]
near = lambda q: min(math.hypot((q['lon'] - a) * 86000, (q['lat'] - b) * 111000) for a, b in P)
dist = lambda a, b: math.hypot((a['lon'] - b['lon']) * 86000, (a['lat'] - b['lat']) * 111000)
now = int(time.time() * 1000); fixed = []
for k, o in J.items():
    vs = [v for v in o.get('views') or [] if v and v.get('cam')]
    if len(vs) < 2: continue
    good = [v for v in vs if v.get('manual')] or [v for v in vs if near(v['cam']) < 150] or vs[:1]
    ref = good[0]['cam']
    hit = False
    for i, v in enumerate(o['views']):
        if not v or not v.get('cam') or v.get('manual'): continue
        d = dist(v['cam'], ref)
        if d > 200:
            fixed.append((k, i, round(d))); hit = True
            v['cam']['lon'], v['cam']['lat'] = ref['lon'], ref['lat']
    if o.get('cam') and o['cam'].get('lon') is not None and dist(o['cam'], ref) > 200 and not any(v.get('manual') and dist(v['cam'], o['cam']) < 50 for v in vs):
        fixed.append((k, 'top', round(dist(o['cam'], ref)))); hit = True
        o['cam']['lon'], o['cam']['lat'] = ref['lon'], ref['lat']
    if hit:
        if 'savedT' in o: o['savedT'] = now
        o['sharedT'] = now
for f in fixed: print(f)
if '--write' in sys.argv:
    keys = sorted(J); D['cams'] = {k: J[k] for k in keys}; D['t'] = max(D.get('t') or 0, now)
    import re
    s = json.dumps(D, separators=(',', ':'), ensure_ascii=False)
    s = re.sub(r',"(?=[^"]+":\{"cam")', ',\n"', s)
    open(F, 'w', encoding='utf-8', newline='').write(s); print('written')
