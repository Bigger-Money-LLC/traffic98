// overlaylib.js - road lines from the sim network, projected into a camera picture (for overlay.js / osmaim.js)
const A = require(require('path').join(__dirname, '../../sandbox/autocal.js'));
const LW = 3.5;
// each directed edge's centre line and its outer edge (lanes on the right; one-way roads centred) near g
function roadLines(net, g, R = 260) {
  const out = [];
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2 || (e.level || 0) !== 0) continue;
    if (!e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < R)) continue;
    const w = (e.nl || 1) * LW, side = e.rev != null ? 1 : 0.5;
    const off = (k) => e.pts.map(([x, y], i) => {
      const [ax, ay] = e.pts[Math.max(0, i - 1)], [bx, by] = e.pts[Math.min(e.pts.length - 1, i + 1)], L = Math.hypot(bx - ax, by - ay) || 1;
      return [x + (k * (by - ay)) / L, y - (k * (bx - ax)) / L];
    });
    out.push({ k: 'edge', p: off(w * side) });
    out.push({ k: e.rev != null ? 'mid' : 'edge', p: off(e.rev != null ? 0 : -w * side) });
  }
  return out;
}
// ground polylines -> pixel polylines, densified so curves bend, split where a point is behind the camera
function toPix(lines, p, W, H) {
  const res = [];
  for (const L of lines) {
    let cur = []; const pts = [];
    for (let i = 0; i + 1 < L.p.length; i++) { const [ax, ay] = L.p[i], [bx, by] = L.p[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 3)); for (let j = 0; j < n; j++) pts.push([ax + ((bx - ax) * j) / n, ay + ((by - ay) * j) / n]); }
    pts.push(L.p[L.p.length - 1]);
    for (const [x, y] of pts) {
      const q = A.camProj(p, W, H, x, y, 0);
      if (!q || Math.abs(q.u) > 4 * W || Math.abs(q.v) > 4 * H) { if (cur.length > 1) res.push({ k: L.k, p: cur }); cur = []; continue; }
      cur.push([+q.u.toFixed(1), +q.v.toFixed(1)]);
    }
    if (cur.length > 1) res.push({ k: L.k, p: cur });
  }
  return res;
}
module.exports = { roadLines, toPix, LW };
