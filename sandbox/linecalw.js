// Traffic98: paint/curb camera re-aim (linecal.js) off the page's thread.
//  {type:'ground', rgba, w, h, aff, roads}  -> {ok, G}   aerial mosaic -> road-paint/curb points (local meters)
//      aff: [a, b, c, d, e, f]: x = a*px + b*py + c, y = d*px + e*py + f. roads: [{pts, hw}] (hw: half width, m)
//  {type:'aim', G, rgba, W, H, p0, o}      -> {ok, r}   one video frame + ground points -> camera
importScripts('autocal.js', 'linecal.js');
function roadMask(roads, x0, y0, n, res) {
  const M = new Uint8Array(n * n);
  for (const r of roads) for (let i = 0; i + 1 < r.pts.length; i++) {
    const [ax, ay] = r.pts[i], [bx, by] = r.pts[i + 1], w = r.hw + 3, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - w - x0) / res)), i1 = Math.min(n - 1, Math.ceil((Math.max(ax, bx) + w - x0) / res));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - w - y0) / res)), j1 = Math.min(n - 1, Math.ceil((Math.max(ay, by) + w - y0) / res));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const x = x0 + (k + 0.5) * res, y = y0 + (j + 0.5) * res, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
      if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= w * w) M[j * n + k] = 1;
    }
  }
  return M;
}
onmessage = (e) => {
  const m = e.data, postMessage = (r) => self.postMessage({ ...r, id: m.id });
  try {
    if (m.type === 'ground') {
      const [a, b, c, d, f, g] = m.aff, toG = (px, py) => [a * px + b * py + c, d * px + f * py + g];
      const c0 = toG(0, 0), c1 = toG(m.w, m.h), x0 = Math.min(c0[0], c1[0]), y0 = Math.min(c0[1], c1[1]);
      const res = 0.5, n = Math.ceil(Math.max(Math.abs(c1[0] - c0[0]), Math.abs(c1[1] - c0[1])) / res) + 2, M = roadMask(m.roads, x0, y0, n, res);
      const onRoad = (x, y) => { const i = Math.floor((x - x0) / res), j = Math.floor((y - y0) / res); return i >= 0 && j >= 0 && i < n && j < n && M[j * n + i] === 1; };
      postMessage({ ok: true, G: groundFeatures(m.rgba, m.w, m.h, toG, onRoad) });
    } else if (m.type === 'aim') {
      const V = videoFeatures(m.rgba, m.W, m.H, m.top);
      postMessage({ ok: true, r: lineCalibrate(m.G, V, m.p0, m.o), feats: V.pts.length });
    } else if (m.type === 'score') {
      postMessage({ ok: true, r: lineScore(m.G, videoFeatures(m.rgba, m.W, m.H, m.top), m.p) });
    }
  } catch (err) { postMessage({ ok: false, error: String((err && err.message) || err) }); }
};
