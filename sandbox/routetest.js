// route.js geometry check: node routetest.js   (LIVE=1 also plans a real route via OSRM + the running serve.js cams)
const { routeIndex, camsOnRoute, routePos, nextOnRoute } = require('./route.js');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
const dLat = (m) => m / 110574, dLon = (m, lat) => m / (111320 * Math.cos((lat * Math.PI) / 180));
const lat0 = 38.88, lon0 = -77.1;
// L route: 3 km east, then 2 km north, points every 500 m (long segments on purpose)
const pts = [];
for (let x = 0; x <= 3000; x += 500) pts.push([lon0 + dLon(x, lat0), lat0]);
for (let y = 500; y <= 2000; y += 500) pts.push([lon0 + dLon(3000, lat0), lat0 + dLat(y)]);
const R = routeIndex(pts);
ok(Math.abs(R.len - 5000) < 5, `length ${R.len.toFixed(0)} m (5000)`);
const at = (x, y) => [lon0 + dLon(x, lat0), lat0 + dLat(y)];
const cams = [
  [...at(2500, 40), 2],    // 0: on, 2500 m
  [...at(700, -60), 1],    // 1: on, 700 m
  [...at(1500, 200), 2],   // 2: off (200 m away)
  [...at(3070, 1200), 2],  // 3: on, 4200 m
  [...at(9000, 9000), 2],  // 4: far away
  [...at(3000, 2100), 2],  // 5: 100 m past the end: off
];
const on = camsOnRoute(R, cams);
ok(JSON.stringify(on.map((c) => c.i)) === '[1,0,3]', 'on-route cams in driving order: ' + on.map((c) => c.i));
ok(Math.abs(on[2].s - 4200) < 5, `along-route distance of cam 3: ${on[2].s.toFixed(0)} (4200)`);
const p = routePos(R, ...at(1000, 30));
ok(p && Math.abs(p.s - 1000) < 5 && Math.abs(p.d - 30) < 2, 'position 1000 m along, 30 m off');
ok(routePos(R, ...at(1000, 400)) === null, '400 m off the route = off route');
const nx = nextOnRoute(on, p.s);
ok(nx && on[nx.k].i === 0 && Math.abs(nx.d - 1500) < 5, 'next camera ahead from 1000 m: cam 0, 1500 m');
ok(nextOnRoute(on, 4300) === null, 'none left after the last one');
// out and back: same road twice -> position keeps counting forward with the hint
const ob = routeIndex([at(0, 0), at(2000, 0), at(0, 5)]);
const p1 = routePos(ob, ...at(1000, 0), 0), p2 = routePos(ob, ...at(1000, 0), 2500);
ok(p1 && p2 && p1.s < 1100 && p2.s > 2900, `out-and-back: ${p1 && p1.s.toFixed(0)} then ${p2 && p2.s.toFixed(0)}`);
// speed: 40k cameras against a 600-point route
const many = Array.from({ length: 40000 }, (_, i) => [lon0 + (i % 200) * 0.0005, lat0 + Math.floor(i / 200) * 0.0005, 2]);
const long = routeIndex(Array.from({ length: 600 }, (_, i) => at(i * 100, Math.sin(i / 20) * 300)));
let t = Date.now(); const hit = camsOnRoute(long, many); t = Date.now() - t;
ok(t < 300, `40k cameras vs 60 km route: ${hit.length} on it, ${t} ms`);

(async () => {
  if (process.env.LIVE) {
    const r = await (await fetch('https://router.project-osrm.org/route/v1/driving/-77.0738,38.8961;-77.0063,38.8973?overview=full&geometries=geojson')).json();
    const all = await (await fetch('http://127.0.0.1:8098/cams')).json();
    const RR = routeIndex(r.routes[0].geometry.coordinates), c = camsOnRoute(RR, all.pts);
    console.log(`LIVE Rosslyn -> Union Station: ${(RR.len / 1609).toFixed(1)} mi, ${c.length} cameras:`);
    for (const x of c) { const d = await (await fetch(`http://127.0.0.1:8098/cam?v=${all.v}&i=${x.i}`)).json(); console.log(`  ${(x.s / 1609).toFixed(2)} mi  ${x.d.toFixed(0)} m off  ${d.n}`); }
  }
  console.log(fail ? 'FAIL' : 'ALL PASS');
})();
