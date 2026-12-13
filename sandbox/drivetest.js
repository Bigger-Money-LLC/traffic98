// drive.js: camera choice ahead of a driver, zoom by speed.  node drivetest.js
const { DRIVE, camScore, pickCam, driveZoom, geoDist, geoBearing } = require('./drive.js');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
// driver on I-66 eastbound-ish at 38.88,-77.10 heading 90 (east)
const me = { lon: -77.10, lat: 38.88, head: 90 };
const off = (dE, dN, kind = 2) => [me.lon + dE / (111320 * Math.cos(38.88 * Math.PI / 180)), me.lat + dN / 110574, kind];
const cams = [off(-400, 0), off(900, 50), off(500, 600), off(1500, 0, 1), off(4000, 0), off(30, -20)];
// 0 behind, 1 ahead 900 m video, 2 ahead-left 45deg 780 m, 3 ahead 1.5 km photo, 4 too far, 5 right under me
ok(camScore(cams[0], me) === Infinity, 'camera behind you is skipped');
ok(camScore(cams[4], me) === Infinity, 'camera 4 km ahead is too far');
ok(camScore(cams[5], me) < Infinity, 'camera right under you counts');
const noUnder = cams.slice(0, 5);
ok(pickCam(noUnder, me, -1) === 1, 'picks the straight-ahead live camera (900 m) over the 45-deg one (780 m) and the photo');
ok(pickCam(noUnder, me, 2) === 2, 'keeps the shown camera if the new best is not clearly better');
ok(pickCam(noUnder, { ...me, head: null }, -1) === 0, 'stopped / no heading: nearest any direction');
ok(pickCam(noUnder, me, 0) === 1, 'shown camera fell behind -> switches');
ok(pickCam(noUnder, me, -1, DRIVE, (i) => i !== 1) === 2, 'only cameras allowed by the filter (in the sim area)');
ok(pickCam([cams[0], cams[4]], me, -1) === -1, 'no camera ahead -> none');
ok(Math.abs(geoBearing(me.lon, me.lat, cams[1][0], cams[1][1]) - 87) < 2 && Math.abs(geoDist(me.lon, me.lat, cams[3][0], cams[3][1]) - 1500) < 5, 'bearing / distance');
ok(driveZoom(0) > driveZoom(13) && driveZoom(13) > driveZoom(30) && driveZoom(60) >= 14.8, 'zooms out with speed: ' + [0, 13, 30].map((v) => driveZoom(v).toFixed(1)).join(' / '));
console.log(fail ? 'FAIL' : 'ALL PASS');
