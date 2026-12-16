// mock-up of the pick-a-direction panel: today's frame with the road map drawn through each of the top 4 road headings
// usage (from anywhere): node mock.js "<camera name>" out.png   (NODE_PATH must reach pngjs and jpeg-js)
const R2=require('module').createRequire(__dirname+'/../../../sandbox/x.js');process.chdir(__dirname+'/../../../sandbox');
const fs=require('fs'),cp=require('child_process');const src=fs.readFileSync('benchhand.js','utf8');const cut=src.indexOf('// ---------- run ----------');
const m={exports:{}};new Function('require','module','exports','__dirname','process',src.slice(0,cut)+';module.exports={shared,handViews,areaFor,toXY,comp,diff,CP};')(R2,m,m.exports,__dirname+'/../../../sandbox',{...process,argv:['','']});
const {shared,handViews,areaFor,toXY,comp,diff,CP}=m.exports;const OL=require(__dirname+'/../../calbench/overlaylib.js');const {PNG}=R2('pngjs');
const W=320,H=240,idx=JSON.parse(fs.readFileSync('data/handbench/index.json','utf8'));
const name=process.argv[2],out=process.argv[3];
const c=shared[name],v=handViews(c)[0],at=c.at||[v.cam.lon,v.cam.lat],a=areaFor(name,at[0],at[1]),g=toXY(a,at[0],at[1]),cam={name},L=CP.camPriors(cam,a.net,g).slice(0,4);
const fr=cp.execFileSync('ffmpeg',['-v','error','-ss','6','-i','data/handbench/'+idx[name].clips[0].f,'-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-s',W+'x'+H,'-'],{maxBuffer:1<<24});
const lines=OL.roadLines(a.net,g),hy=comp(v.cam.yaw),G=new PNG({width:2*W+6,height:2*H+6});G.data.fill(40);
const put=(img,x,y,r,gg,b)=>{x|=0;y|=0;if(x<0||y<0||x>=img.width||y>=img.height)return;const i=4*(y*img.width+x);img.data[i]=r;img.data[i+1]=gg;img.data[i+2]=b;img.data[i+3]=255};
const seg=(img,ox,oy,x0,y0,x1,y1,col)=>{const n=Math.ceil(Math.hypot(x1-x0,y1-y0));for(let k=0;k<=n;k++){const x=x0+(x1-x0)*k/(n||1),y=y0+(y1-y0)*k/(n||1);if(x<0||y<24||x>=W||y>=H)continue;put(img,ox+x,oy+y,...col);put(img,ox+x+1,oy+y,...col)}};
L.forEach((q,i)=>{const p=CP.camPriorPose(cam,a.net,g,W,H,i,L);if(!p)return;const ox=(i%2)*(W+6),oy=(i>>1)*(H+6);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const j=4*(y*W+x);put(G,ox+x,oy+y,fr[j],fr[j+1],fr[j+2])}
 for(const l of OL.toPix(lines,p,W,H))for(let k=1;k<l.p.length;k++)seg(G,ox,oy,l.p[k-1][0],l.p[k-1][1],l.p[k][0],l.p[k][1],l.k==='mid'?[255,200,0]:[255,255,0]);
 const right=diff(comp(p.yaw),hy)<=30;if(right)for(let t=0;t<4;t++)for(let x=0;x<W;x++){put(G,ox+x,oy+t,0,220,0);put(G,ox+x,oy+H-1-t,0,220,0)}
 // big digit box top-left
 for(let y=28;y<52;y++)for(let x=4;x<28;x++)put(G,ox+x,oy+y,0,0,0);
 const D={1:['010','110','010','010','111'],2:['111','001','111','100','111'],3:['111','001','111','001','111'],4:['101','101','111','001','001']}[i+1];
 D.forEach((r,ry)=>[...r].forEach((ch,rx)=>{if(ch==='1')for(let y=0;y<4;y++)for(let x=0;x<4;x++)put(G,ox+9+rx*5+x,oy+30+ry*4+y,255,255,255)}));
 console.log(i+1,'compass',Math.round(comp(p.yaw)),'off by',Math.round(diff(comp(p.yaw),hy)),q.road)});
fs.writeFileSync(out,PNG.sync.write(G));
