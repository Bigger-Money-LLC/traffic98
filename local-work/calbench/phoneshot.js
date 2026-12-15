// Phone-sized screenshots of map.html: node phoneshot.js out.png ["js to run before the shot"] [wait ms]
const path = require('path'), fs = require('fs'), { spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), PORT = 9440 + (Date.now() % 50);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', prof = path.join(process.env.TMPDIR || __dirname, 'ph-prof-' + Date.now());
const ed = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let ws, id = 0, sid; const pend = new Map(), errs = [];
const send = (method, params = {}, s) => new Promise((ok, no) => { const i = ++id; pend.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, method, params, sessionId: s })); });
(async () => {
  let ver; for (let k = 0; k < 80 && !ver; k++) { await sleep(500); ver = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
  ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => { const o = JSON.parse(m.data); if (o.id && pend.has(o.id)) { const p = pend.get(o.id); pend.delete(o.id); o.error ? p.no(new Error(o.error.message)) : p.ok(o.result); }
    if (o.method === 'Runtime.exceptionThrown') errs.push((o.params.exceptionDetails.exception?.description || o.params.exceptionDetails.text).split('\n')[0]); };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  sid = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Runtime.enable', {}, sid);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, sid);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sid);
  await send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' }, sid);
  await send('Browser.grantPermissions', { permissions: ['geolocation'], origin: 'http://localhost:8098' });
  await send('Emulation.setGeolocationOverride', { latitude: 38.8818, longitude: -77.1068, accuracy: 8 }, sid);
  await send('Page.navigate', { url: 'http://localhost:8098/map.html' }, sid); await sleep(7000);
  if (process.argv[3]) { const r = await send('Runtime.evaluate', { expression: process.argv[3], awaitPromise: true, returnByValue: true }, sid); if (r.exceptionDetails) console.log('EVAL ERR', JSON.stringify(r.exceptionDetails).slice(0, 300)); else if (r.result.value !== undefined) console.log(JSON.stringify(r.result.value).slice(0, 1500)); }
  await sleep(+(process.argv[4] || 2500));
  const { data } = await send('Page.captureScreenshot', { format: 'png' }, sid);
  fs.writeFileSync(process.argv[2] || 'phone.png', Buffer.from(data, 'base64')); console.log('saved', process.argv[2], errs.length ? 'ERRORS: ' + errs.join(' || ') : '');
  ed.kill(); process.exit(0);
})().catch((e) => { console.log('FAIL', e.message); ed.kill(); process.exit(1); });
