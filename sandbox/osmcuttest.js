// osmcuttest.js - does a square cut from Geofabrik (osmcut.js) match what Overpass returns for it?
// Needs the square already cut (node osmcut.js district-of-columbia) and the internet (asks Overpass live).
//   node osmcuttest.js            DC squares: roads 38.9,-77.05,38.95,-77 + buildings 38.9,-77.04,38.92,-77.02
//   node osmcuttest.js r s,w,n,e  any square (r roads / b buildings)
// Prints way/node differences and, for roads, the simulator's network built from each (edge count, length).
// Small differences are expected: OSM edits made between the Geofabrik extract (daily) and now.
const fs = require('fs');
const O = require('./osm.js'), { cacheFile } = require('./osmcut.js');
require('./net.js');
const jobs = process.argv[2] ? [[process.argv[2], process.argv[3].split(',').map(Number)]]
  : [['r', [38.9, -77.05, 38.95, -77]], ['b', [38.9, -77.04, 38.92, -77.02]]];
async function live(q) {
  const H = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
  for (let k = 0; k < 12; k++) {
    const h = H[k % H.length]; if (k >= H.length) await new Promise((r) => setTimeout(r, 5000));
    try {
      const r = await fetch(h, { signal: AbortSignal.timeout(120e3), method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)' } });
      const t = await r.text(); if (r.ok && t.startsWith('{') && !t.includes('"remark": "runtime error')) return JSON.parse(t);
      console.log('  ', new URL(h).host, r.status, t.slice(0, 120).replace(/\s+/g, ' '));
    } catch (e) { console.log('  ', new URL(h).host, e.message); }
  }
  throw new Error('Overpass busy, try again');
}
(async () => {
  let bad = 0;
  for (const [k, box] of jobs) {
    const q = O.osmCellQuery(box, k === 'r' ? 0 : 2), f = cacheFile(q);
    if (!fs.existsSync(f)) { console.log('not cut yet:', k, box.join(',')); bad++; continue; }
    const cut = JSON.parse(fs.readFileSync(f, 'utf8')), lv = await live(q);
    const by = (a, t) => new Map(a.elements.filter((x) => x.type === t).map((x) => [x.id, x]));
    const cw = by(cut, 'way'), lw = by(lv, 'way'), cn = by(cut, 'node'), ln = by(lv, 'node');
    const onlyLive = [...lw.keys()].filter((i) => !cw.has(i)), onlyCut = [...cw.keys()].filter((i) => !lw.has(i));
    const st = (t) => JSON.stringify(Object.entries(t || {}).sort());
    const tagd = [...lw].filter(([i, w]) => cw.has(i) && st(cw.get(i).tags) !== st(w.tags)).length;
    const nd = [...lw].filter(([i, w]) => cw.has(i) && cw.get(i).nodes.join() !== w.nodes.join()).length;
    let moved = 0; for (const [i, n] of ln) { const c = cn.get(i); if (c && (c.lat !== n.lat || c.lon !== n.lon || st(c.tags) !== st(n.tags))) moved++; }
    let geo = 0; if (k === 'b') for (const [i, w] of lw) { const c = cw.get(i); if (c && JSON.stringify(c.geometry) !== JSON.stringify(w.geometry)) geo++; }
    console.log(`${k === 'r' ? 'roads' : 'buildings'} ${box.join(',')}: live ${lw.size} ways / cut ${cw.size}; only live ${onlyLive.length}, only cut ${onlyCut.length},` +
      ` tags differ ${tagd}, node lists differ ${nd}${k === 'r' ? `, nodes ${ln.size}/${cn.size} (pos/tags differ ${moved})` : `, geometry differs ${geo}`}`);
    if (onlyLive.length) console.log('   only live:', onlyLive.slice(0, 6).join(' '));
    if (onlyCut.length) console.log('   only cut:', onlyCut.slice(0, 6).join(' '));
    const share = (onlyLive.length + onlyCut.length + tagd + nd) / Math.max(1, lw.size);
    if (share > 0.01) { bad++; console.log('   FAIL: more than 1% of ways differ'); }
    if (k === 'r') {
      const a = O.osmToBase(lv, box), c = O.osmToBase(cut, box);
      const sz = (b) => JSON.stringify(Object.keys(b).map((x) => [x, Array.isArray(b[x]) ? b[x].length : typeof b[x]]));
      console.log('   network from live:', sz(a), '\n   network from cut: ', sz(c));
    }
  }
  console.log(bad ? `${bad} FAILED` : 'ALL PASS');
  process.exit(bad ? 1 : 0);
})();
