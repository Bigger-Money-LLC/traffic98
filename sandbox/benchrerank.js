// Justin's 3-step plan, steps 2-3: re-rank the top-4 headings by clip motion (daylight clips in data/handbench/clips).
// Step 2: re-rank the top-4 road headings by evidence from the daylight clip. Tilt and zoom stay at the class medians
// (camPriorPose), so no candidate can win by going wide. Features per candidate:
//   onroad  share of moving things whose ground point lands on a mapped road (any direction)
//   along   how well ground motion runs along the nearest road (|cos|; direction sign ignored)
//   speed   share of ground speeds in a car's range (2-40 m/s) - a wrong aim/zoom gives silly speeds
//   keep    keep-right agreement (signed), used only to split two candidates ~180 deg apart
const R2=require('module').createRequire(''+__dirname+'/x.js');process.chdir(__dirname);
const fs=require('fs');const src=fs.readFileSync('benchhand.js','utf8');const cut=src.indexOf('// ---------- run ----------');
const m={exports:{}};new Function('require','module','exports','__dirname','process',src.slice(0,cut)+';module.exports={cases,comp,diff,handPose,CP};')(R2,m,m.exports,__dirname,{...process,argv:['','']});
const {cases,comp,diff,handPose,CP}=m.exports;const MR=R2('./motionread.js'),LC=R2('./linecal.js');
const W=320,H=240,fps=8,dt=1/fps,K=4,idx=JSON.parse(fs.readFileSync('data/handbench/index.json','utf8'));
const segD=(x,y,a,b)=>{const vx=b[0]-a[0],vy=b[1]-a[1],L2=vx*vx+vy*vy||1,t=Math.max(0,Math.min(1,((x-a[0])*vx+(y-a[1])*vy)/L2));return{d:Math.hypot(x-a[0]-t*vx,y-a[1]-t*vy),tx:vx/Math.sqrt(L2),ty:vy/Math.sqrt(L2)}};
function nearRoad(lanes,x,y){let b=null;for(const l of lanes)for(let i=1;i<l.pts.length;i++){const s=segD(x,y,l.pts[i-1],l.pts[i]);if(!b||s.d<b.d)b=s}return b}
function feats(p,lanes,V){let n=0,on=0,al=0,sp=0,na=0;
 for(const v of V){const a=LC.camRay(p,W,H,v.u,v.v),b=LC.camRay(p,W,H,v.u+v.du,v.v+v.dv);if(!a||!b)continue;
  if(Math.hypot(a.x-p.x,a.y-p.y)>350)continue;n++;const r=nearRoad(lanes,a.x,a.y);const gx=b.x-a.x,gy=b.y-a.y,gl=Math.hypot(gx,gy);
  const s=gl/dt;if(s>=2&&s<=40)sp++;
  if(r&&r.d<12){on++;if(gl>1e-3){al+=Math.abs(gx*r.tx+gy*r.ty)/gl;na++}}}
 const tot=Math.max(1,V.length);return{n,onroad:on/tot,along:na?al/na:0,speed:sp/tot,keep:MR.mrScore(p,W,H,lanes,V)}}
const flowOf=(cs)=>{const e=idx[cs.name];if(!e||!e.clips||!e.clips.length)return null;const cf=''+require('os').tmpdir()+'/t98flow_'+e.clips[0].f.replace(/\W/g,'_')+'_'+fps+'.json';
 if(fs.existsSync(cf))return JSON.parse(fs.readFileSync(cf));let V=[];try{V=MR.mrFlow(MR.mrFrames('data/handbench/'+e.clips[0].f,{W,H,fps}),{top:24})}catch(err){}fs.writeFileSync(cf,JSON.stringify(V));return V};
const FS={},HF=[];const COMBO={os:x=>x.f.onroad+x.f.speed,osr:x=>x.f.onroad+x.f.speed-0.1*x.i,osr2:x=>x.f.onroad+x.f.speed-0.2*x.i,ox:x=>x.f.onroad*x.f.speed};const seen=new Set(),out={};const rows=[];let left=0,noclip=0;
for(const cs of cases()){if(seen.has(cs.name))continue;seen.add(cs.name);if(cs.grp==='ptz'){left++;continue}
 const V=flowOf(cs);if(!V||V.length<15){noclip++;continue}
 const net=cs.a.net,hy=comp(cs.v.cam.yaw),lanes=MR.mrLanes(net,cs.g),cam={name:cs.name},L=CP.camPriors(cam,net,cs.g).slice(0,K);
 const C=L.map((c,i)=>({i,c,p:CP.camPriorPose(cam,net,cs.g,W,H,i,L)})).filter(x=>x.p);if(!C.length)continue;
 const hf=feats(handPose(cs,W),lanes,V);HF.push([cs.name,hf.onroad,hf.along,hf.speed]);
 for(const x of C){x.f=feats(x.p,lanes,V);x.e=diff(comp(x.p.yaw),hy);x.s=x.f.onroad+x.f.along+x.f.speed-0.03*x.i}
 let w=C.reduce((a,b)=>b.s>a.s?b:a);
 if(C.some(x=>x.e<=30)&&C.some(x=>x.e>30))for(const k of ['onroad','along','speed','keep','n']){const t=C.reduce((a,b)=>b.f[k]>a.f[k]?b:a);FS[k]=(FS[k]||0)+(t.e<=30?1:0)}if(C.some(x=>x.e<=30)&&C.some(x=>x.e>30)){FS.first=(FS.first||0)+(C[0].e<=30?1:0);for(const [nm,fn] of Object.entries(COMBO)){const t=C.reduce((a,b)=>fn(b)>fn(a)?b:a);FS[nm]=(FS[nm]||0)+(t.e<=30?1:0)}}FS.cases=(FS.cases||0)+(C.some(x=>x.e<=30)&&C.some(x=>x.e>30)?1:0);FS.chance=(FS.chance||0)+(C.some(x=>x.e<=30)&&C.some(x=>x.e>30)?C.filter(x=>x.e<=30).length/C.length:0);
 // keep-right only between the winner and a candidate ~180 deg from it that scored close
 const opp=C.find(x=>x!==w&&diff(comp(x.p.yaw),comp(w.p.yaw))>150&&x.s>w.s-0.15);if(opp&&opp.f.keep>w.f.keep+0.1)w=opp;
 const r={grp:cs.grp,first:C[0].e,rerank:w.e,ceil:Math.min(...C.map(x=>x.e))};(out[cs.grp]=out[cs.grp]||[]).push(r);(out.all=out.all||[]).push(r);
 rows.push(cs.name.slice(0,36).padEnd(36)+' first '+String(Math.round(C[0].e)).padStart(3)+' rerank '+String(Math.round(w.e)).padStart(3)+'  '+C.map(x=>`${Math.round(x.e)}:${x.f.onroad.toFixed(2)}/${x.f.along.toFixed(2)}/${x.f.speed.toFixed(2)}`).join(' '))}
if(process.env.ROWS)console.log(rows.join('\n'));
console.log('PTZ left out:',left,' no usable clip:',noclip);
for(const g of ['hwy','int','all']){const a=out[g]||[];const pc=(k)=>Math.round(100*a.filter(r=>r[k]<=30).length/a.length)+'%';console.log(g.padEnd(4),'n',a.length,' first',pc('first'),' rerank',pc('rerank'),' top-4 ceiling',pc('ceil'))}

console.log('picked right by one feature alone (of cases with a right and a wrong choice):',JSON.stringify(FS));

if(process.env.HAND){HF.sort((a,b)=>a[1]-b[1]);for(const h of HF)console.log(h[0].slice(0,36).padEnd(36),h.slice(1).map(x=>x.toFixed(2)).join(' '))}
