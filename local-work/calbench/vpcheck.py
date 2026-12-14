# Does the main traffic vanishing point (from car tracks) sit on the true horizon? (daylight clips, unchanged views only)
import json, math
import numpy as np
from motion import tracks_of, vps_of, cam_R
S = json.load(open('arl/day/same.json'))
rows = []
for b, r in sorted(S.items()):
    if not r or r[0] < 11 or r[1] > 15: continue
    d = json.load(open(f'arl/data/{b}.json')); p = d['truth']['cam']
    F = np.load(f'arl/day/{b}.npy'); T = tracks_of(F, int(d.get('top') or 12)); V = vps_of(T)
    if not V: print(f'{b[:34]:35s} tracks {len(T)} no VP'); continue
    v = V[0][0]
    rr = np.array([300 * v[0] / v[2], 300 * v[1] / v[2], p['f']]) if abs(v[2]) > 1e-6 else np.array([v[0], v[1], 0])
    rr /= np.linalg.norm(rr); hz = math.degrees(math.asin(np.clip(rr @ (cam_R(p) @ [0, 0, 1.0]), -1, 1)))
    rows.append(hz); print(f'{b[:34]:35s} tracks {len(T):4d}  vp support {V[0][1] if len(V[0]) > 1 else "?"}  hz {hz:+5.1f} deg', flush=True)
a = np.abs(rows); print(f'{len(a)} cams: |hz| median {np.median(a):.1f}, within 1 deg {np.mean(a < 1):.0%}, within 2 deg {np.mean(a < 2):.0%}')
