import json, math, re, sys, time
F = 'data/shared-calib.json'
D = json.load(open(F, encoding='utf-8')); J = D['cams']; now = int(time.time() * 1000)
fov = lambda v: 2 * math.degrees(math.atan(v.get('W', 352) / 2 / v['cam']['f']))
for k, o in J.items():
    vs = o.get('views') or []
    bad = [i for i, v in enumerate(vs) if v and v.get('cam') and not v.get('manual') and fov(v) > 130]
    if not bad or len(bad) == len(vs): continue
    cur = vs[o['vi']] if isinstance(o.get('vi'), int) and 0 <= o['vi'] < len(vs) else None
    keep = [v for i, v in enumerate(vs) if i not in bad]
    if cur not in keep: cur = next((v for v in keep if v.get('manual')), keep[-1])
    o['views'] = keep; o['vi'] = keep.index(cur)
    for f in ('cam', 'auto', 'pins', 'W', 'H'): o[f] = cur.get(f)
    o['manual'] = bool(cur.get('manual'))
    if 'savedT' in o: o['savedT'] = now
    o['sharedT'] = now
    print(k, 'dropped', bad, 'now vi', o['vi'], 'of', len(keep))
if '--write' in sys.argv:
    D['cams'] = {k: J[k] for k in sorted(J)}; D['t'] = max(D.get('t') or 0, now)
    s = re.sub(r',"(?=[^"]+":\{"cam")', ',\n"', json.dumps(D, separators=(',', ':'), ensure_ascii=False))
    open(F, 'w', encoding='utf-8', newline='').write(s); print('written')
