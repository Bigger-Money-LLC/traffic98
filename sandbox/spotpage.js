// spotpage.js - makes local-work/calbench/spotcheck.html: for every camera with a hand view, the aerial photo around it
// (Virginia's VBMP imagery, loaded by the browser that opens the page) with the feed's listed spot (red ring, and a
// dashed 9 m circle around it) and each hand view's spot (green dot, short line = its heading). For looking at where the
// pole (or its shadow) really is. View only: the page stores and sends nothing.
// Usage: node spotpage.js   then open local-work/calbench/spotcheck.html in a browser on a computer that can reach the
// aerial photo site (this cloud computer cannot).
process.chdir(__dirname);
const fs = require('fs');
const shared = JSON.parse(fs.readFileSync('data/shared-calib.json', 'utf8')).cams, idx = JSON.parse(fs.readFileSync('data/handbench/index.json', 'utf8'));
const spot = {}; for (const l of fs.readFileSync('data/handbench/results/camera-spot.csv', 'utf8').trim().split('\n').slice(1)) { const m = l.match(/^"((?:[^"\\]|\\.)*)",(\d+),(\w+)/); if (m) (spot[JSON.parse('"' + m[1] + '"')] ||= { grp: m[3] }); }
const cams = [];
for (const [name, c] of Object.entries(shared)) {
  const hv = (c.views && c.views.length ? c.views : [c]).filter((v) => v.manual && v.cam); if (!hv.length) continue;
  const e = idx[name], listed = e && e.lon != null ? [e.lon, e.lat] : c.at; if (!listed) continue;
  cams.push({ name, grp: (spot[name] || {}).grp || '', listed, hand: hv.map((v) => ({ lon: v.cam.lon, lat: v.cam.lat, yaw: v.cam.yaw })) });
}
cams.sort((a, b) => a.grp.localeCompare(b.grp) || a.name.localeCompare(b.name));
const html = `<!doctype html><meta charset="utf-8"><title>Camera spots on the aerial photo</title>
<style>body{font:14px sans-serif;margin:12px;background:#222;color:#eee}.cam{display:inline-block;margin:6px;vertical-align:top;width:400px}
.box{position:relative;width:400px;height:400px;overflow:hidden;background:#444}.box img{position:absolute;width:256px;height:256px}
.lab{font-size:12px;margin-top:2px}svg{position:absolute;left:0;top:0}</style>
<h3>Camera spots on the aerial photo</h3>
<p>Red ring = the spot the camera feed lists, dashed = 9 m around it. Green dot = where you put the camera in a hand view, its line = where it looks. Each picture is about 93 m across (north up).</p>
<div id="all"></div>
<script>
const AERIAL='https://vginmaps.vdem.virginia.gov/arcgis/rest/services/VBMP_Imagery/MostRecentImagery_WGS/MapServer/tile/{z}/{y}/{x}';
const CAMS=${JSON.stringify(cams)};
const Z=19,N=256*2**Z,S=400;
const px=(lon,lat)=>[(lon+180)/360*N,(1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*N];
for(const c of CAMS){
  const [cx,cy]=px(c.listed[0],c.listed[1]),x0=cx-S/2,y0=cy-S/2,mpp=156543.03*Math.cos(c.listed[1]*Math.PI/180)/2**Z;
  const d=document.createElement('div');d.className='cam';const b=document.createElement('div');b.className='box';d.appendChild(b);
  for(let ty=Math.floor(y0/256);ty<=Math.floor((y0+S)/256);ty++)for(let tx=Math.floor(x0/256);tx<=Math.floor((x0+S)/256);tx++){
    const im=new Image();im.src=AERIAL.replace('{z}',Z).replace('{y}',ty).replace('{x}',tx);im.style.left=(tx*256-x0)+'px';im.style.top=(ty*256-y0)+'px';b.appendChild(im);}
  let g='<svg width="'+S+'" height="'+S+'"><circle cx="'+S/2+'" cy="'+S/2+'" r="'+(9/mpp)+'" fill="none" stroke="#ff0" stroke-dasharray="4 4"/><circle cx="'+S/2+'" cy="'+S/2+'" r="7" fill="none" stroke="#f33" stroke-width="3"/>';
  let far=0;
  for(const h of c.hand){const [hx,hy]=px(h.lon,h.lat),u=hx-x0,v=hy-y0;far=Math.max(far,Math.hypot(hx-cx,hy-cy)*mpp);
    g+='<line x1="'+u+'" y1="'+v+'" x2="'+(u+Math.cos(h.yaw)*40)+'" y2="'+(v-Math.sin(h.yaw)*40)+'" stroke="#3f3" stroke-width="2"/><circle cx="'+u+'" cy="'+v+'" r="5" fill="#3f3" stroke="#000"/>';}
  b.insertAdjacentHTML('beforeend',g+'</svg>');
  d.insertAdjacentHTML('beforeend','<div class="lab"><b>'+c.name.replace(/</g,'&lt;')+'</b> ('+c.grp+') hand spot '+far.toFixed(0)+' m from the listed spot</div>');
  document.getElementById('all').appendChild(d);}
</script>`;
fs.writeFileSync('../local-work/calbench/spotcheck.html', html);
console.log(`spotcheck.html: ${cams.length} cameras`);
