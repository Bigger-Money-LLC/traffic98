// New-view re-aim with position + height known (PTZ): how far off is the zoom, and the overlay?
// Usage: node fovbench.js [ANG=0|1] [filter]
const { load, poseErr, ok, LCm, RAW } = require('./bench.js'), fs = require('fs'), D = Math.PI / 180;
const MODE = process.argv[2] || '0';   // 0: search yaw/pitch/zoom   y: truth pitch/zoom/roll known (what traffic VPs give), search yaw only
const filt = process.argv[3] || '';
const list = fs.readdirSync(RAW).filter((f) => f.endsWith('.json') && !f.endsWith('.aer.json')).map((f) => f.slice(0, -5)).filter((b) => b.includes(filt));
const fov = (p, W) => 2 * Math.atan(W / 2 / p.f) / D;
let good = 0, n = 0; const fr = [];
for (const b of list) {
  const m = load(b), V = LCm.videoFeatures(m.union, m.W, m.H, m.top), h = m.T.h, f0 = m.W / 2 / Math.tan(22.5 * D), t0 = Date.now();
  const r = MODE === 'y' ? LCm.lineCalibrate(m.G, V, { ...m.T, yaw: 0 }, { lock: true, pitchSpan: 1, zoomSpan: 1.03 })
    : LCm.lineCalibrate(m.G, V, { x: m.T.x, y: m.T.y, h, yaw: 0, pitch: Math.atan2(h, 60), f: f0, roll: 0 }, { lock: true, pitchSpan: 15, zoomSpan: 3 });
  const e = poseErr(m.T, r.p, m.W, m.H, m.top), dy = ((((r.p.yaw - m.T.yaw) / D) % 360) + 540) % 360 - 180;
  n++; if (ok(e)) good++; fr.push(fov(r.p, m.W) / fov(m.T, m.W));
  const tc = LCm.lineScore(m.G, V, m.T).cost;
  console.log(b.slice(0, 26).padEnd(26), `cost true ${tc.toFixed(3)} got ${r.cost.toFixed(3)} fov true ${fov(m.T, m.W).toFixed(0)} got ${fov(r.p, m.W).toFixed(0)}  yaw err ${dy.toFixed(1)}  px med ${e.med.toFixed(1)} p90 ${e.p90.toFixed(1)} ${ok(e) ? 'OK' : ''}  fit ${r.fit.toFixed(2)}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
fr.sort((a, b) => a - b);
console.log(`MODE=${MODE}: ${good}/${n} ok; fov ratio got/true median ${fr[n >> 1].toFixed(2)}`);
