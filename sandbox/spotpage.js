// spotpage.js - makes local-work/calbench/spotcheck.html: for every camera with a hand view, the aerial photo around it
// (Virginia's VBMP imagery, loaded by the browser that opens the page) with the feed's listed spot (red ring, and a
// dashed 9 m circle around it) and each hand view's spot (green dot, short line = its heading). For looking at where the
// pole (or its shadow) really is. Wheel zooms one picture (its name stays on it), a click marks the pole base and
// writes its spot and distances on the picture. Marks stay in that browser only; the page sends nothing.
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
// cameras marked PTZ (data/ptz-cams.json) go last, tagged PTZ: their pole spot still helps, their views don't stay put
const PTZ = new Set(fs.existsSync('data/ptz-cams.json') ? JSON.parse(fs.readFileSync('data/ptz-cams.json', 'utf8')).cams : []);
for (const c of cams) if (PTZ.has(c.name)) c.grp = 'PTZ';
cams.sort((a, b) => (a.grp === 'PTZ') - (b.grp === 'PTZ') || a.grp.localeCompare(b.grp) || a.name.localeCompare(b.name));
const html = `<!doctype html><meta charset="utf-8"><title>Camera spots on the aerial photo</title>
<style>body{font:14px sans-serif;margin:12px;background:#222;color:#eee}.cam{display:inline-block;margin:6px;vertical-align:top;width:400px}
.box{position:relative;width:400px;height:400px;overflow:hidden;background:#444;cursor:crosshair}.view{position:absolute;left:0;top:0;width:400px;height:400px;transform-origin:0 0}
.view img{position:absolute;width:256px;height:256px}svg{position:absolute;left:0;top:0;overflow:visible}
.tag{position:absolute;left:0;right:0;padding:3px 6px;background:rgba(0,0,0,.72);font-size:13px;pointer-events:none;z-index:2}.tag.t{top:0}.tag.b{bottom:0;color:#8cf}
#marks{white-space:pre;font:12px monospace;background:#111;padding:6px;max-height:200px;overflow:auto}</style>
<h3>Camera spots on the aerial photo</h3>
<p>Red ring = the spot the camera feed lists, dashed = 9 m around it. Green dot = where you put the camera in a hand view, its line = which way it looks.
Mouse wheel over a picture zooms it (the camera name stays on the picture), drag moves it, a click marks the pole base (blue cross) and writes where it is on the picture. Double-click resets the zoom. Marks are kept in this browser only.</p>
<div id="all"></div><h4>Pole marks</h4><div id="marks"></div>
<script>
const AERIAL='https://vginmaps.vdem.virginia.gov/arcgis/rest/services/VBMP_Imagery/MostRecentImagery_WGS/MapServer/tile/{z}/{y}/{x}';
const CAMS=${JSON.stringify(cams)};
const Z=19,N=256*2**Z,S=400,KEY='spotcheck:marks';
const px=(lon,lat)=>[(lon+180)/360*N,(1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*N];
const ll=(x,y)=>[x/N*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y/N)))*180/Math.PI];
let MARKS={};try{MARKS=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
const esc=(t)=>String(t).replace(/[&<>]/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
function listMarks(){document.getElementById('marks').textContent=Object.entries(MARKS).map(([n,m])=>n+'  pole '+m.lat.toFixed(6)+', '+m.lon.toFixed(6)+'  '+m.dl.toFixed(1)+' m from listed, '+m.dh.toFixed(1)+' m from yours').join('\\n')||'(none yet)';}
for(const c of CAMS){
  const [cx,cy]=px(c.listed[0],c.listed[1]),x0=cx-S/2,y0=cy-S/2,mpp=156543.03*Math.cos(c.listed[1]*Math.PI/180)/2**Z;
  const d=document.createElement('div');d.className='cam';const b=document.createElement('div');b.className='box';d.appendChild(b);
  const v=document.createElement('div');v.className='view';b.appendChild(v);
  for(let ty=Math.floor(y0/256);ty<=Math.floor((y0+S)/256);ty++)for(let tx=Math.floor(x0/256);tx<=Math.floor((x0+S)/256);tx++){
    const im=new Image();im.src=AERIAL.replace('{z}',Z).replace('{y}',ty).replace('{x}',tx);im.style.left=(tx*256-x0)+'px';im.style.top=(ty*256-y0)+'px';im.draggable=false;v.appendChild(im);}
  let g='<svg width="'+S+'" height="'+S+'"><circle cx="'+S/2+'" cy="'+S/2+'" r="'+(9/mpp)+'" fill="none" stroke="#ff0" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/><circle cx="'+S/2+'" cy="'+S/2+'" r="7" fill="none" stroke="#f33" stroke-width="3" vector-effect="non-scaling-stroke"/>';
  let far=0;const hs=[];
  for(const h of c.hand){const [hx,hy]=px(h.lon,h.lat),u=hx-x0,w=hy-y0;hs.push([hx,hy]);far=Math.max(far,Math.hypot(hx-cx,hy-cy)*mpp);
    g+='<line x1="'+u+'" y1="'+w+'" x2="'+(u+Math.cos(h.yaw)*40)+'" y2="'+(w-Math.sin(h.yaw)*40)+'" stroke="#3f3" stroke-width="2" vector-effect="non-scaling-stroke"/><circle cx="'+u+'" cy="'+w+'" r="5" fill="#3f3" stroke="#000" vector-effect="non-scaling-stroke"/>';}
  v.insertAdjacentHTML('beforeend',g+'<g class="pole"></g></svg>');
  b.insertAdjacentHTML('beforeend','<div class="tag t"><b>'+esc(c.name)+'</b> ('+c.grp+') yours is '+far.toFixed(0)+' m from listed</div><div class="tag b"></div>');
  const tagB=b.querySelector('.tag.b'),pg=v.querySelector('.pole');
  let k=1,ox=0,oy=0,drag=null,moved=false;
  const apply=()=>{v.style.transform='translate('+ox+'px,'+oy+'px) scale('+k+')';pg.innerHTML=pg.dataset.u?'<path d="M'+(pg.dataset.u-8/k)+' '+(pg.dataset.v-8/k)+'l'+16/k+' '+16/k+'m0 '+(-16/k)+'l'+(-16/k)+' '+16/k+'" stroke="#2af" stroke-width="3" vector-effect="non-scaling-stroke"/>':'';};
  const show=(m)=>{pg.dataset.u=m.x-x0;pg.dataset.v=m.y-y0;apply();tagB.textContent='pole '+m.lat.toFixed(6)+', '+m.lon.toFixed(6)+' | '+m.dl.toFixed(1)+' m from listed, '+m.dh.toFixed(1)+' m from yours';};
  if(MARKS[c.name])show(MARKS[c.name]);
  b.addEventListener('wheel',(e)=>{e.preventDefault();const r=b.getBoundingClientRect(),mx=e.clientX-r.left,my=e.clientY-r.top,k2=Math.min(12,Math.max(1,k*(e.deltaY<0?1.25:0.8)));
    ox=mx-(mx-ox)*k2/k;oy=my-(my-oy)*k2/k;k=k2;if(k===1){ox=0;oy=0;}apply();},{passive:false});
  b.addEventListener('mousedown',(e)=>{drag=[e.clientX,e.clientY,ox,oy];moved=false;});
  window.addEventListener('mousemove',(e)=>{if(!drag)return;const dx=e.clientX-drag[0],dy=e.clientY-drag[1];if(Math.hypot(dx,dy)>3)moved=true;if(moved){ox=drag[2]+dx;oy=drag[3]+dy;apply();}});
  window.addEventListener('mouseup',(e)=>{if(!drag)return;const was=moved;drag=null;if(was||!b.contains(e.target))return;
    const r=b.getBoundingClientRect(),u=(e.clientX-r.left-ox)/k,w=(e.clientY-r.top-oy)/k,X=x0+u,Y=y0+w,[lon,lat]=ll(X,Y);
    const dh=Math.min(...hs.map(([hx,hy])=>Math.hypot(X-hx,Y-hy)))*mpp,m={x:X,y:Y,lon,lat,dl:Math.hypot(X-cx,Y-cy)*mpp,dh};
    MARKS[c.name]=m;try{localStorage.setItem(KEY,JSON.stringify(MARKS))}catch(err){}show(m);listMarks();});
  b.addEventListener('dblclick',(e)=>{e.preventDefault();k=1;ox=0;oy=0;apply();});
  document.getElementById('all').appendChild(d);}
listMarks();
</script>`;
fs.writeFileSync('../local-work/calbench/spotcheck.html', html);
console.log(`spotcheck.html: ${cams.length} cameras`);
