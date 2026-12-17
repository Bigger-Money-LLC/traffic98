// Area-wide lane audit: sweep 0.05-deg road squares, count in-lanes at junctions that the raw lane rule leaves with no
// movement ("lanes to nowhere"), and whether OSM has real lane markings (turn:lanes) for them.
//   node lanearea.js [s,w,n,e]   (default: DC metro inside/around the Beltway)   -> writes lanearea.json
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), { cacheFile } = require('./osmcut.js');
const [S0, W0, N0, E0] = (process.argv[2] || '38.75,-77.35,39.05,-76.85').split(',').map(Number);
const g = 0.05, f2 = (v) => +v.toFixed(2), M = 0.006;   // margin so junctions at a square's edge see all their roads
const loadSq = (a, b) => { const f = cacheFile(O.osmCellQuery([f2(a * g), f2(b * g), f2((a + 1) * g), f2((b + 1) * g)], 0)); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).elements : null; };
const out = { squares: [], spots: [] };
const T = { checked: 0, raw: 0, withTags: 0, tagUsed: 0, tagChanged: 0, left: 0, approaches: 0, multi: 0, multiTagged: 0, orphanAppr: 0, orphanTagged: 0, missing: 0, byCls: {}, cause: {} };
const t0 = Date.now();
for (let a = Math.floor(S0 / g + 1e-9); a * g < N0 - 1e-9; a++) for (let b = Math.floor(W0 / g + 1e-9); b * g < E0 - 1e-9; b++) {
  const sq = [f2(a * g), f2(b * g), f2((a + 1) * g), f2((b + 1) * g)];
  const els = new Map();
  let ok = true;
  for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) { const e = loadSq(a + da, b + db); if (!e) { if (!da && !db) ok = false; continue; } for (const x of e) if (x.type === 'node' || (x.tags && x.tags.highway)) els.set(x.type + x.id, x); }
  if (!ok) { T.missing++; continue; }
  const bbox = [sq[0] - M, sq[1] - M, sq[2] + M, sq[3] + M], [s, w, n, e] = bbox, nd = new Map();
  for (const x of els.values()) if (x.type === 'node') nd.set(x.id, x);
  const seg = (p, q) => p && q && Math.max(p.lat, q.lat) >= s && Math.min(p.lat, q.lat) <= n && Math.max(p.lon, q.lon) >= w && Math.min(p.lon, q.lon) <= e;
  const ways = [], keep = new Set(), tags = {};
  for (const x of els.values()) { if (x.type !== 'way' || !x.nodes.some((id, k) => k && seg(nd.get(x.nodes[k - 1]), nd.get(id)))) continue; ways.push(x); tags[x.id] = x.tags; for (const id of x.nodes) keep.add(id); }
  let base, net;
  try { base = O.osmToBase({ elements: [...[...nd.values()].filter((x) => keep.has(x.id)), ...ways] }, bbox); net = N.buildNet(base, []); }
  catch (err) { console.log(sq.join(','), 'build failed:', err.message); continue; }
  const P = base.proj, at = (id) => { const q = net.nodes[id]; return [P.lat0 + q.y / P.ky, P.lon0 + q.x / P.kx]; };
  const R = { sq, checked: 0, raw: 0, left: 0 };
  for (const i in net.edges) {
    const ed = net.edges[i], node = ed.to;
    if (!net.junctions.has(node)) continue;
    const [la, lo] = at(node); if (la < sq[0] || la >= sq[2] || lo < sq[1] || lo >= sq[3]) continue;   // count each junction once
    const outs = (net.outs[node] || []).filter((x) => net.edges[x].to !== ed.from || net.outs[node].length === 1);
    if (outs.length < 2) continue;
    const nl = ed.nl || 1, wt = tags[String(i).split('.')[0]] || {}, dir = String(i).endsWith('r') ? 'backward' : 'forward';
    const tagged = !!(wt['turn:lanes'] || wt['turn:lanes:' + dir]);
    T.approaches++; if (nl > 1) { T.multi++; if (tagged) T.multiTagged++; } else continue;
    const orph = [], tg = N.laneTagged(net, i, outs), tr = (n2, a, o) => (tg && tg.get(o)) || N.laneRule(n2, a, o);
    if (tg) { T.tagUsed++; if (outs.some((o) => tg.get(o) && String(tg.get(o).slice(0, 2)) !== String(N.laneRule(net, i, o).slice(0, 2)))) T.tagChanged++; }
    for (let l = 0; l < nl; l++) {
      R.checked++;
      const has = (f) => outs.some((o) => { const r = f(net, i, o); return l >= r[0] && l <= r[1]; });
      if (!has(N.laneRule)) orph.push(l);
      if (!has(tr)) { T.withTags++; const why = !tagged ? 'no tag' : !ed.tl ? 'tag not on end piece' : ed.tl.length !== nl ? 'arrow count != lanes' : !tg ? 'node not plain junction' : 'arrow points nowhere'; (T.why ||= {})[why] = (T.why[why] || 0) + 1; if (why === 'arrow points nowhere' && (T.ex ||= []).length < 6) T.ex.push([+la.toFixed(5), +lo.toFixed(5), wt.name, ed.tl.map((x) => x.join(';')).join('|'), 'lane ' + l, outs.map((o) => (N.turnAngle(net, i, o) * 57.3).toFixed(0)).join(',')]); }
      if (!has(N.laneRange)) R.left++;
    }
    if (!orph.length) continue;
    R.raw += orph.length; T.orphanAppr++; if (tagged) T.orphanTagged++;
    const cls = ed.cls || '?'; T.byCls[cls] = (T.byCls[cls] || 0) + orph.length;
    const sumOut = outs.reduce((s2, o) => s2 + (net.edges[o].nl || 1), 0), maxOut = Math.max(...outs.map((o) => net.edges[o].nl || 1));
    const cause = nl > sumOut ? 'more lanes in than all roads out combined' : nl > maxOut ? 'more lanes in than the widest road out' : 'lanes fit, rule misassigned';
    T.cause[cause] = (T.cause[cause] || 0) + orph.length;
    out.spots.push({ lat: +la.toFixed(5), lon: +lo.toFixed(5), name: wt.name || wt.ref || cls, cls, lanes: nl, orphan: orph, outs: outs.map((o) => net.edges[o].nl || 1), tagged, cause });
  }
  T.checked += R.checked; T.raw += R.raw; T.left += R.left; out.squares.push(R);
  process.stdout.write(`${sq.join(',')}  lanes ${R.checked}  orphaned ${R.raw}  left ${R.left}  (${((Date.now() - t0) / 1000).toFixed(0)} s)\n`);
}
out.total = T;
fs.writeFileSync(__dirname + '/lanearea.json', JSON.stringify(out));
console.log('\nTOTAL', JSON.stringify(T, null, 1));
