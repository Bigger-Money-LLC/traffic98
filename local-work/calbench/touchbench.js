// Is the paint touch-up (lineTouchUp: locked position, +-3 deg, +-15% zoom) accurate enough to correct a ~1-2 deg aim
// error, or is its own scatter bigger than that? Run from the hand aim, and from the hand aim knocked 2 deg off.
// Usage: node touchbench.js [filter]
const { load, poseErr, LCm } = require('./bench.js'), fs = require('fs');
const D = Math.PI / 180, filt = process.argv[2] || '';
const list = fs.readdirSync(require('./bench.js').RAW).filter((f) => f.endsWith('.json') && !f.endsWith('.aer.json')).map((f) => f.slice(0, -5)).filter((b) => b.includes(filt));
const deg = (p, T) => [(p.yaw - T.yaw) / D, (p.pitch - T.pitch) / D, p.f / T.f];
for (const b of list) {
  const m = load(b), V = LCm.videoFeatures(m.union, m.W, m.H, m.top), T = m.T, out = [];
  for (const [ky, kp] of [[0, 0], [2, -2], [-2, 1.5]]) {
    const p0 = { ...T, yaw: T.yaw + ky * D, pitch: T.pitch + kp * D };
    const r = LCm.lineTouchUp(m.G, V, p0), e0 = poseErr(T, p0, m.W, m.H, m.top).med, e1 = poseErr(T, r.p, m.W, m.H, m.top).med;
    const d = deg(r.p, T);
    out.push(`start ${ky >= 0 ? '+' : ''}${ky}/${kp >= 0 ? '+' : ''}${kp}: ${r.moved ? 'moved' : 'kept '} -> yaw ${d[0].toFixed(2)} pitch ${d[1].toFixed(2)} zoom ${d[2].toFixed(3)} | px err ${e0.toFixed(1)}->${e1.toFixed(1)}`);
  }
  console.log(b.slice(0, 30).padEnd(30), '\n   ' + out.join('\n   '));
}
