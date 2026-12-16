// clicks.js - where the right direction sits among the four road suggestions, per hand view (each view is counted twice in n: once for its place, once for how close)
const R2=require('module').createRequire(__dirname+'/../../../sandbox/x.js');process.chdir(__dirname+'/../../../sandbox');
const fs=require('fs');const src=fs.readFileSync('benchhand.js','utf8');const cut=src.indexOf('// ---------- run ----------');
const m={exports:{}};new Function('require','module','exports','__dirname','process',src.slice(0,cut)+';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP};')(R2,m,m.exports,__dirname+'/../../../sandbox',{...process,argv:['','']});
const {shared,handViews,group,areaFor,toXY,comp,diff,CP}=m.exports;const W=320,H=240;
const csv=fs.readFileSync('data/handbench/results/hand-views-vs-today.csv','utf8').trim().split('\n').slice(1).map(l=>l.match(/("[^"]*"|[^,]*)(,|$)/g).map(s=>s.replace(/,$/,'').replace(/^"|"$/g,'')));
const T={};let row=0;const add=(set,g,k)=>{for(const key of [set+'|all',set+'|'+g]){T[key]=T[key]||{n:0};T[key].n++;T[key][k]=(T[key][k]||0)+1}};
for(const name of Object.keys(shared)){const hv=handViews(shared[name]);for(const v of hv){const st=(csv[row++]||[])[1];const c=shared[name],at=c.at||[v.cam.lon,v.cam.lat],a=areaFor(name,at[0],at[1]);if(!a)continue;
 const g=toXY(a,at[0],at[1]),grp=group(name,c,a,g),cam={name},L=CP.camPriors(cam,a.net,g).slice(0,4),hy=comp(v.cam.yaw);
 const E=L.map((_,i)=>CP.camPriorPose(cam,a.net,g,W,H,i,L)).filter(Boolean).map(p=>diff(comp(p.yaw),hy));
 const k=E.findIndex(e=>e<=30);const fine=k>=0&&E[k]<=10;
 const r=k<0?'miss':k===0?'first':'r'+k;
 if(process.env.LIST&&st==="still matches")console.log("L",grp,k,E.map(Math.round).join(" "),name); for(const set of ['all139',...(st==='still matches'?['match44']:[])]){add(set,grp,r);add(set,grp,k<0?'missx':fine?'within10':'touchup')}}}
for(const [key,o] of Object.entries(T).sort())console.log(key.padEnd(14),JSON.stringify(o));
