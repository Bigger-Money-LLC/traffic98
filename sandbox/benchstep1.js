// Justin's 3-step plan, step 1: sort first-guess heading misses (>30 deg) into reversal / wrong road / tilt-zoom / stale / other.
const R2=require('module').createRequire(''+__dirname+'/x.js');process.chdir(__dirname);
const fs=require('fs');const src=fs.readFileSync('benchhand.js','utf8');const cut=src.indexOf('// ---------- run ----------');
const m={exports:{}};new Function('require','module','exports','__dirname','process',src.slice(0,cut)+';module.exports={cases,comp,diff,handPose,CP};')(R2,m,m.exports,__dirname,{...process,argv:['','']});
const {cases,comp,diff,CP}=m.exports;const W=320,H=240;
const seen=new Set(),cls={},rows=[];let n=0,hit=0,top4=0;const byG={};
for(const cs of cases()){if(seen.has(cs.name))continue;seen.add(cs.name);n++;const g=cs.grp;byG[g]=byG[g]||{n:0,hit:0,top4:0};byG[g].n++;
 const hy=comp(cs.v.cam.yaw),cam={name:cs.name},L=CP.camPriors(cam,cs.a.net,cs.g).slice(0,8);
 const P=L.map((c,i)=>({c,p:CP.camPriorPose(cam,cs.a.net,cs.g,W,H,i,L)})).filter(x=>x.p).map(x=>({...x,e:diff(comp(x.p.yaw),hy)}));
 const put=(k,extra='')=>{(cls[k]=cls[k]||[]).push(cs.name+extra)};
 const in4=P.slice(0,4).some(x=>x.e<=30);if(in4){top4++;byG[g].top4++}
 if(g==='ptz'){put('d','');continue}
 if(!P.length){put('e',' (no road guess)');continue}
 const e0=P[0].e;if(e0<=30){hit++;byG[g].hit++;continue}
 const best=P.reduce((a,b)=>b.e<a.e?b:a);
 const same=best.c.road===P[0].c.road;
 if(e0>=150)put('a',` [${g}] ${Math.round(e0)}deg`);
 else if(best.e<=30&&!same)put('b',` [${g}] took ${P[0].c.road} for ${best.c.road}`);
 else if(best.e<=30&&same&&diff(comp(best.p.yaw),comp(P[0].p.yaw))>=120)put('a',` [${g}] ${Math.round(e0)}deg (other way on a bend)`);
 else if(best.e<=30&&same)put('e',` [${g}] same road, ${Math.round(diff(comp(best.p.yaw),comp(P[0].p.yaw)))}deg from first guess`);
 else put('e',` [${g}] no road guess within 30deg (best ${Math.round(best.e)})`);}
const miss=Object.entries(cls).filter(([k])=>k!=='d').reduce((s,[,v])=>s+v.length,0);
console.log('cameras',n,'first guess within 30:',hit,'top-4 has one within 30:',top4,JSON.stringify(byG));
for(const k of ['a','b','c','d','e']){const v=cls[k]||[];console.log(`\n(${k}) ${v.length}`+(k!=='d'&&miss?` = ${Math.round(100*v.length/miss)}% of heading misses`:''));for(const s of v)console.log('   ',s)}
