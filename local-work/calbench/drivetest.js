// Headless drive-mode soak: phone-sized map.html, fake GPS driving a line past cameras (some offline), auto camera on.
// Logs every page exception / console error, renderer crash, JS heap and which camera is up.
//   node drivetest.js [secs=180]   needs serve.js on :8098.  ROUTE=lat1,lon1,lat2,lon2 to change the drive.
const path = require('path'), { spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), PORT = 9390 + (Date.now() % 50), SECS = +(process.argv[2] || 180);
const R = (process.env.ROUTE || '38.884,-77.041,38.852,-77.062').split(',').map(Number);   // I-395 SB past MM 9.61 / 9.2 (offline)
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', prof = path.join(process.env.TMPDIR || __dirname, 'drv-prof-' + Date.now());
const ed = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
let ws, id = 0, sid; const pend = new Map(), errs = [];
const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const i = ++id; pend.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
(async () => {
  let ver; for (let k = 0; k < 80 && !ver; k++) { await sleep(500); ver = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
  ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => { const o = JSON.parse(m.data);
    if (o.id && pend.has(o.id)) { const p = pend.get(o.id); pend.delete(o.id); return o.error ? p.no(new Error(o.error.message)) : p.ok(o.result); }
    if (o.method === 'Runtime.exceptionThrown') errs.push('EXC ' + (o.params.exceptionDetails.exception?.description || o.params.exceptionDetails.text).split('\n').slice(0, 3).join(' | '));
    if (o.method === 'Runtime.consoleAPICalled' && o.params.type === 'error') errs.push('ERR ' + o.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200));
    if (o.method === 'Inspector.targetCrashed') errs.push('RENDERER CRASHED');
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  sid = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  for (const d of ['Runtime', 'Inspector', 'Page']) await send(d + '.enable', {}, sid);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, sid);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sid);   // phone CSS (pointer: coarse)
  await send('Browser.grantPermissions', { permissions: ['geolocation'], origin: 'http://localhost:8098' });
  // JIT=<m>: random GPS wander each fix (a parked phone's fix drifts 5-30 m); SPEED=<m/s> is sent as coords.speed
  const JIT = +(process.env.JIT || 0), SPD = process.env.SPEED;
  let t = 0; const at = () => { const f = Math.min(1, t / SECS), r = JIT * Math.sqrt(Math.random()), a = Math.random() * 2 * Math.PI;
    const o = { latitude: R[0] + (R[2] - R[0]) * f + r * Math.cos(a) / 110574, longitude: R[1] + (R[3] - R[1]) * f + r * Math.sin(a) / (111320 * Math.cos(R[0] * Math.PI / 180)), accuracy: JIT ? Math.max(8, JIT) : 8 };
    if (SPD !== undefined) o.speed = +SPD;
    return o; };
  await send('Emulation.setGeolocationOverride', at(), sid);
  await send('Page.navigate', { url: 'http://localhost:8098/map.html' }, sid); await sleep(6000);
  await ev(`localStorage.setItem('t98:driveOk','1'); localStorage.setItem('t98:driveCam','1'); DRIVE.camAuto=true; driveToggle(); window.__r=0; map.on('render',()=>__r++); 1`);
  // PROF=<s>: sample JS allocations for that long once driving, print the top allocating functions
  if (process.env.PROF) setTimeout(async () => {
    await send('HeapProfiler.enable', {}, sid); await send('HeapProfiler.startSampling', { samplingInterval: 65536, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true }, sid);
    await sleep(+process.env.PROF * 1000);
    const { profile } = await send('HeapProfiler.stopSampling', {}, sid), agg = {};
    const walk = (n) => { const f = n.callFrame, k = (f.functionName || '(anon)') + ' ' + f.url.split('/').pop() + ':' + (f.lineNumber + 1);
      agg[k] = (agg[k] || 0) + n.selfSize; (n.children || []).forEach(walk); };
    walk(profile.head); const tot = Object.values(agg).reduce((a, b) => a + b, 0);
    console.log('ALLOC total MB', (tot / 1e6).toFixed(0), 'in', process.env.PROF, 's');
    Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, v]) => console.log('  ALLOC', (v / 1e6).toFixed(1).padStart(7), 'MB', k));
  }, 60000);
  // WHO=1: at 60 s, count what asks the map to redraw for 5 s (stack frames outside maplibre)
  if (process.env.WHO) setTimeout(async () => {
    await ev(`window.__who={}; const o=map.triggerRepaint.bind(map); map.triggerRepaint=function(){const st=(new Error().stack||'').split('\\n').slice(2).filter(l=>!/maplibre/.test(l)).slice(0,2).map(l=>l.trim().replace(/https?:\\/\\/[^/]+\\//,'')).join(' < ')||'(maplibre internal)';__who[st]=(__who[st]||0)+1;return o();}; setTimeout(()=>{map.triggerRepaint=o},5000); 1`);
    await sleep(5500);
    const w = await ev('JSON.stringify(__who)'); Object.entries(JSON.parse(w)).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([k, v]) => console.log('  WHO', v, k.slice(0, 200)));
  }, 60000);
  let last = '', lastShot = ''; const VS = { n: 0, me: 0, cam: 0 };
  for (t = 0; t <= SECS; t += 2) {
    await send('Emulation.setGeolocationOverride', at(), sid).catch(() => {}); await sleep(2000);
    const s = await ev(`JSON.stringify({cam:$('cam').hidden?'-':$('camT').textContent.replace('Camera - ',''), s:$('camS').textContent.slice(0,70), vw:$('camV').videoWidth, heap:Math.round((performance.memory||{}).usedJSHeapSize/1e6), head:DRIVE.fix&&DRIVE.fix.head!=null?Math.round(DRIVE.fix.head):null, v:DRIVE.fix&&+DRIVE.fix.v.toFixed(1), brg:Math.round(map.getBearing()), z:+map.getZoom().toFixed(1), area:A&&A.base?A.base.bbox.map(x=>x.toFixed(3)).join(','):'-', vids:document.querySelectorAll('video').length, ort:!!window.ort, fps:(()=>{const r=__r;__r=0;return r/2})(), srcs:Object.keys(map.style.sourceCaches||map.style.tileManagers||{}).length, canv:Object.values(map.style.sourceCaches||map.style.tileManagers||{}).filter(c=>(c._source||c.getSource()).type==='canvas').length, easing:map.isEasing(), cvs:document.querySelectorAll('canvas').length})`).catch((e) => 'EVAL FAIL ' + e.message);
    if (s !== last || t % 30 === 0) console.log(String(t).padStart(4), s); last = s;
    // VIEW=1: are you and the shown camera both on screen, outside the drive bar and camera box? SHOT=<dir>: a picture per camera
    if (process.env.VIEW || process.env.SHOT) {
      const v = JSON.parse(await ev(`(()=>{const cv=map.getCanvas().getBoundingClientRect(),ob=['driveBar','cam'].map(i=>document.getElementById(i)).filter(e=>e&&!e.hidden).map(e=>e.getBoundingClientRect());
        const ok=(m)=>{if(!m||!m._map)return null;const p=map.project(m.getLngLat()),x=p.x+cv.left,y=p.y+cv.top;return x>8&&x<cv.right-8&&y>8&&y<cv.bottom-8&&!ob.some(r=>x>r.left&&x<r.right&&y>r.top&&y<r.bottom)};
        return JSON.stringify({me:ok(DRIVE.marker),cam:ok(DRIVE.camPin),z:+map.getZoom().toFixed(1),camUp:!document.getElementById('cam').hidden})})()`));
      if (v.camUp && t > 10) { VS.n++; if (v.me) VS.me++; if (v.cam) VS.cam++; }
      const cn = s.slice(0, 60);
      if (process.env.SHOT && v.camUp && cn !== lastShot) { lastShot = cn; await sleep(2500);
        const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }, sid);
        require('fs').writeFileSync(process.env.SHOT + '/drive_' + t + '.jpg', Buffer.from(data, 'base64')); console.log('  SHOT', t, JSON.stringify(v)); }
    }
    while (errs.length) console.log('  !!', errs.shift());
  }
  if (process.env.VIEW || process.env.SHOT) console.log('VIEW with a camera up:', VS.n, 'samples | you visible', VS.me, '| camera visible', VS.cam);
  ed.kill(); process.exit(0);
})().catch((e) => { console.log('FAIL', e.message); ed.kill(); process.exit(1); });
