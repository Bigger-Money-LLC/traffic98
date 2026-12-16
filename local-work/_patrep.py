"""Summarise _pat.js output. usage: python _patrep.py <prefix> [areas...]"""
import json, statistics as st, collections, sys
W = 'C:/Users/godis/projects/traffic98/local-work/'
def pct(a, ps):
    a = sorted(a)
    return [round(a[min(len(a) - 1, int(len(a) * p))], 2) for p in ps] if a else None
def report(pref, areas=('i395_arl', 'houston_katy', 'la_405', 'i66_arl')):
    for a in areas:
        try: d = json.load(open(W + f'{pref}_{a}.json'))[a]
        except Exception as e: print(a, 'n/a'); continue
        R = d['R']; P = d['pts']
        print(f"== {a}  cars {d['cars']} done {d['done']} coll {d['coll']} lost {d['lost']:.1f} veh-h")
        q = [p['q'] for p in P]
        print('  flow/ln q50/90/99/max', pct(q, (.5, .9, .99, .999)), ' k veh/km/ln q50/90/99', pct([p['k'] for p in P], (.5, .9, .99)))
        top = sorted(P, key=lambda p: -p['q'])[:max(1, len(P) // 50)]
        print('  top2% 1-min flows: q', round(st.mean(p['q'] for p in top)), 'speed km/h', round(st.mean(p['v'] for p in top)), 'k', round(st.mean(p['k'] for p in top), 1))
        cong = [p for p in P if p['vr'] < 0.5]
        print('  congested lane-min share', round(len(cong) / len(P), 3), ' their flow', round(st.mean(p['q'] for p in cong)) if cong else '-', ' their k', round(st.mean(p['k'] for p in cong), 1) if cong else '-')
        # FD by density bins
        bins = collections.defaultdict(list)
        for p in P: bins[min(int(p['k'] // 10) * 10, 150)].append(p)
        print('  FD k->q(v):', ' '.join(f"{k}:{round(st.mean(x['q'] for x in v))}({round(st.mean(x['v'] for x in v))})" for k, v in sorted(bins.items()) if len(v) >= 3))
        hw = R['hw']
        print('  headways s q5/25/50', pct(hw, (.05, .25, .5)), ' share<1s', round(sum(h < 1 for h in hw) / len(hw), 3), ' share<1.5s', round(sum(h < 1.5 for h in hw) / len(hw), 3))
        print('  free-flow v/limit q15/50/85 sd', pct(R['ffs'], (.15, .5, .85)), round(st.pstdev(R['ffs']), 3), ' mph median/85th', pct([v for _, v in R['ffsMph']], (.5, .85)), ' limits', collections.Counter(round(l) for l, _ in R['ffsMph']).most_common(3))
        if R.get('artT'): print('  arterial: stopped time share', round(R['artStopT']/R['artT'],3), ' of it at a signal', round(R['artSigStopT']/max(R['artStopT'],1),2), ' signals/km', round(R['artSig']/max(R['artKm'],.01),2), ' mean speed km/h', round(R['vkmArt']/R['artT']*3600,1))
        print('  LC per veh-km fwy', round(R['lcFwy'] / max(1, R['vkmFwy']), 3), ' arterial stops/veh-km', round(R['stopsArt'] / max(1, R['vkmArt']), 2))
        print('  slow fwy time share', round(R['slowT'] / max(1, R['fwyT']), 3), {k: round(v / max(1, R['slowT']), 2) for k, v in sorted(R['slowAt'].items(), key=lambda x: -x[1])})
        if 'laneV' in R:
            for n, arr in sorted(R['laneV'].items()):
                print(f'  lane speed km/h {n} lanes (left->right)', [round(s / max(c, 1) * 3.6) for s, c in arr])
        byN = collections.defaultdict(dict)
        for k, v in R['laneUse'].items(): n, i = map(int, k.split(':')); byN[n][i] = v
        for n in sorted(byN):
            tot = sum(byN[n].values()); print(f'  lane use {n} lanes (left->right)', [round(byN[n].get(i, 0) / tot, 2) for i in range(n)], 'n', tot)
if __name__ == '__main__':
    report(sys.argv[1], sys.argv[2:] or ('i395_arl', 'houston_katy', 'la_405', 'i66_arl'))
