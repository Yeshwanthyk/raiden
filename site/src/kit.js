/* The shared kit: zerolang wasm springs and noise, one draw loop, the running cast, props and comic bursts. */
const INK="#2A2250",YEL="#FFCD2F",CREAM="#FFF5DF",RED="#FF5645",CYAN="#4BBBCD",ORG="#FF9F2E",GRN="#5BD79A",PUR="#9A6BE0",PINK="#FF9EB5";
const still=matchMedia("(prefers-reduced-motion:reduce)"),$=q=>document.querySelector(q);
const clamp=(v,a=0,b=1)=>v<a?a:v>b?b:v,ease=v=>{v=clamp(v);return v*v*(3-2*v)},pick=a=>a[Math.random()*a.length|0],TAU=Math.PI*2;
const code=s=>{try{return new WebAssembly.Module(Uint8Array.from(atob(s),c=>c.charCodeAt(0)))}catch{return null}};
const NZM=code("@NOISE@"),SPM=code("@SPRING@"),NZ=NZM&&new WebAssembly.Instance(NZM).exports,nf=NZ&&new Float32Array(NZ.memory.buffer);
const noise=(x,y,s=1)=>{if(!nf)return 0;nf[0]=x;nf[1]=y;NZ.noise_grad_2d(16,0,s);return nf[4]};
const bits=new DataView(new ArrayBuffer(4));
/* Each spring is 16 floats: position 0-2, stiffness 3, velocity 4-6, damping 7, target 8-10. A module holds 768 in its one page of memory
   and steps at most 256 a call. */
class Springs{
  constructor(){this.pages=[];this.n=0;this.free=[]}
  add(x=0,y=0,z=0,w=9){let s=this.free.pop();
    if(!s){const i=this.n++,p=i/768|0;if(!this.pages[p]){const e=SPM&&new WebAssembly.Instance(SPM).exports;this.pages[p]={e,n:0,f:new Float32Array(e?e.memory.buffer:65536/4)}}
      this.pages[p].n++;const o=i%768*16;s=this.pages[p].f.subarray(o,o+16)}
    s.fill(0);s[0]=s[8]=x;s[1]=s[9]=y;s[2]=s[10]=z;s[3]=w;s[7]=1;return s}
  drop(s){this.free.push(s)}
  step(dt){bits.setFloat32(0,dt);for(const p of this.pages){
    if(still.matches){for(let i=0;i<p.n*16;i+=16)for(let k=0;k<3;k++){p.f[i+k]=p.f[i+8+k];p.f[i+4+k]=0}}
    else if(p.e)for(let i=0;i<p.n;i+=256)p.e.spring_damper_crit_f32(i*64,Math.min(256,p.n-i),bits.getInt32(0));
    else for(let i=0;i<p.n*16;i+=16){const w=p.f[i+3],x=Math.exp(-w*dt);for(let k=0;k<3;k++){const d=p.f[i+k]-p.f[i+8+k],c=(p.f[i+4+k]+w*d)*dt;p.f[i+4+k]=(p.f[i+4+k]-w*c)*x;p.f[i+k]=p.f[i+8+k]+(d+c)*x}}}}
}
const springs=new Springs();

/* One loop draws whichever canvases are on screen. */
const scenes=new Set(),ticks=[];let looping=false,T=0,then=0;
const again=()=>still.matches?setTimeout(()=>loop(performance.now()),400):requestAnimationFrame(loop);
const loop=now=>{const raw=(now-then)/1000,dt=still.matches?Math.min(raw,.5):clamp(raw,.001,1/20);then=now;if(!still.matches)T+=dt;
  let any=false;for(const s of scenes)any=any||s.on;
  if(any){for(const f of ticks)f(dt);springs.step(dt)}
  for(const s of scenes){if(!s.on)continue;const w=s.cv.clientWidth,h=s.cv.clientHeight,d=Math.min(devicePixelRatio||1,2);if(!w||!h)continue;
    if(s.cv.width!==Math.round(w*d)||s.cv.height!==Math.round(h*d)){s.cv.width=Math.round(w*d);s.cv.height=Math.round(h*d)}
    if(s.g){s.g.setTransform(d,0,0,d,0,0);s.g.clearRect(0,0,w,h);s.g.lineJoin=s.g.lineCap="round"}
    s.paint(s.g,w,h,dt,d)}
  looping=any&&!document.hidden;if(looping)again()};
const poke=()=>{if(!looping&&!document.hidden){looping=true;then=performance.now();again()}};
const scene=(cv,paint,gl)=>{const s={cv,g:gl?null:cv.getContext("2d"),on:false,paint};scenes.add(s);
  new IntersectionObserver(es=>{s.on=es.at(-1).isIntersecting;poke()},{rootMargin:"60px"}).observe(cv);return s};
document.addEventListener("visibilitychange",poke);

/* The cast: raiden's own portraits, given seated bodies. jacket, paws */
const CAST={amber:["#FEFAE5",ORG,RED],blaze:["#5B4664","#DB8848",RED],cyan:["#2478C5","#39C0EC","#FFF1D6"],emerald:[YEL,GRN,"#FF7A3D"],falcon:["#43408C","#F4ECD8",ORG],
  kitsune:["#F0503C","#EDEAE2",INK],mecha:["#FFF1D6","#86B6F2","#2C62C9"],owl:["#74454C","#8F8FDF",ORG],panda:["#FFF1D6","#40386A","#7FBF5F"],panther:["#B8295C","#8F4274","#FFF1D6"],
  ronin:["#1F7D8C","#BF544F",YEL],tiger:["#332C78",ORG,"#FFF1D6"],valkyrie:["#9A5BC9","#FFB347","#FFF1D6"],witch:["#8D5BC4","#DB8848",YEL],wolf:["#3F9A63","#7F95C2","#FFF1D6"]};
const FACES=Object.keys(CAST),HEM={},heads=new Image();
heads.onload=()=>{const c=document.createElement("canvas");c.width=192;c.height=1;const q=c.getContext("2d",{willReadFrequently:true});
  FACES.forEach((f,i)=>{for(const row of [188,180]){q.clearRect(0,0,192,1);q.drawImage(heads,i%5*192,(i/5|0)*192+row,192,1,0,0,192,1);const d=q.getImageData(0,0,192,1).data;let a=192,b=0;for(let x=0;x<192;x++)if(d[x*4+3]>128){a=Math.min(a,x);b=Math.max(b,x)}HEM[f]=[a/192-.5,b/192-.5];if(b>a)break}});
  document.dispatchEvent(new Event("heads"));poke()};
/* One of the crew, built like raiden's own sprites: seated, paws out, laptop when working. No legs; they get around by hopping.
   x,y is the ground under it, s the size of its head, z how high it is, sq how squashed. */
const paw=(g,x,y,c,r=.075)=>{g.fillStyle=c;g.beginPath();g.arc(x,y,r,0,TAU);g.fill();g.stroke()};
function buddy(g,{face,x,y,s,dir=1,z=0,sq=0,lean=0,pose="",hold="",t=T,shade=true}){
  if(!HEM[face])return;const [coat,fur]=CAST[face],[h0,h1]=HEM[face],i=FACES.indexOf(face),air=z>s*.03,b0=Math.max(h0+.015,-.44),b1=Math.min(h1-.015,.44);
  g.save();g.translate(x,y);
  if(shade){const k=1-clamp(z/s)*.45;g.fillStyle="rgba(42,34,80,.2)";g.beginPath();g.ellipse(0,0,s*.42*k,s*.075*k,0,0,TAU);g.fill()}
  const breath=air?0:Math.sin(t*2.2+i*1.7)*.012,mid=(1-Math.abs(dir))*.12;
  g.translate(0,-z);g.rotate(lean);g.scale((dir<0?-1:1)*s*(1+sq*.7+mid*.2),s*(1-sq+breath));g.lineJoin=g.lineCap="round";g.lineWidth=.03;g.strokeStyle=INK;
  g.fillStyle=coat;g.beginPath();g.roundRect(b0,-.225,b1-b0,.195,[.02,.02,.13,.13]);g.fill();g.stroke();
  g.save();g.translate(0,-.2);g.rotate(air?0:Math.sin(t*1.5+i)*.018);g.drawImage(heads,i%5*192+1,(i/5|0)*192+1,190,190,-.5,-1,1,1);g.restore();
  const fy=air?-.015:-.045;for(const q of [-1,1]){g.fillStyle=fur;g.beginPath();g.ellipse(q*(air?.13:.17),fy,.125,.07,air?q*.35:0,0,TAU);g.fill();g.stroke()}
  const flat=f=>{g.save();if(dir<0)g.scale(-1,1);f();g.restore()};
  if(pose==="type"){const a=Math.max(0,Math.sin(t*13+i))*.035,b=Math.max(0,-Math.sin(t*13+i))*.035;paw(g,-.33,-.15-a,fur);paw(g,.33,-.15-b,fur);
    g.fillStyle="#7F7BEA";g.beginPath();g.roundRect(-.29,-.32,.58,.28,.04);g.fill();g.stroke();g.fillStyle="#fff";g.beginPath();g.roundRect(-.35,-.06,.7,.07,.03);g.fill();g.stroke();
    flat(()=>{g.fillStyle="#fff";g.font="900 .15px R";g.textAlign="center";g.textBaseline="middle";g.fillText("›_",0,-.19)})}
  else if(hold==="pr"){paw(g,-.25,-.17,fur);paw(g,.25,-.17,fur);g.fillStyle=GRN;g.beginPath();g.roundRect(-.22,-.3,.44,.25,.05);g.fill();g.stroke();flat(()=>{g.fillStyle=INK;g.font="900 .17px R";g.textAlign="center";g.textBaseline="middle";g.fillText("PR",0,-.17)})}
  else if(pose==="cheer"){const w=Math.sin(t*10)*.025;paw(g,-.42,-.38+w,fur,.1);paw(g,.42,-.38-w,fur,.1)}
  else if(pose==="wave")paw(g,.43+Math.sin(t*7)*.035,-.38,fur,.1);
  else if(pose==="point")paw(g,-.46-Math.max(0,Math.sin(t*7))*.04,-.32,fur,.1);
  else if(pose==="think")paw(g,.15,-.24,fur,.09);
  g.restore()}

/* Things to work on. Drawn 100 wide, standing on 0,0. p is how far along, 0 to 1; dt the seconds since it finished. */
const put=(g,c,f)=>{g.beginPath();f();if(c){g.fillStyle=c;g.fill()}g.stroke()};
const PROPS={
  bug(g,p,t,done){const hit=done?0:Math.pow(Math.abs(Math.sin(t*5)),12)*.16;g.translate(0,-34);if(done)g.rotate(Math.PI);g.scale(1+hit,1-hit);
    for(const s of [-1,1])for(let i=0;i<3;i++){const w=Math.sin(t*(done?3:12)+i*2+s)*4;g.beginPath();g.moveTo(-20+i*20,6);g.lineTo(-26+i*24+w,30);g.stroke()}
    g.beginPath();g.moveTo(36,-20);g.quadraticCurveTo(50,-46,62,-40);g.moveTo(30,-24);g.quadraticCurveTo(36,-52,48,-52);g.stroke();
    put(g,INK,()=>g.arc(36,-4,20,0,TAU));put(g,RED,()=>g.ellipse(-6,-4,42,31,0,0,TAU));g.beginPath();g.moveTo(-6,-35);g.lineTo(-6,27);g.stroke();
    g.fillStyle=INK;for(const [x,y,r] of [[-26,-14,7],[-28,8,5],[14,-16,6],[12,8,7]]){g.beginPath();g.arc(x,y,r,0,TAU);g.fill()}
    g.strokeStyle=CREAM;g.lineWidth=3.5;for(const x of [36,48]){g.beginPath();if(done){g.moveTo(x-4,-10);g.lineTo(x+3,-3);g.moveTo(x+3,-10);g.lineTo(x-4,-3);g.stroke()}else{g.arc(x-1,-7,3.5,0,TAU);g.fillStyle=CREAM;g.fill()}}},
  paint(g,p,t,done){put(g,"#C9D3EA",()=>{g.moveTo(-14,-18);g.lineTo(14,-18);g.lineTo(24,0);g.lineTo(-24,0);g.closePath()});put(g,"#fff",()=>g.roundRect(-58,-106,116,88,9));
    g.save();g.beginPath();g.roundRect(-50,-98,100,72,4);g.clip();g.fillStyle=CREAM;g.fillRect(-50,-98,100,72);const w=100*p,on=x=>x<-50+w;g.fillStyle=INK;g.fillRect(-50,-98,w,72);
    [[-40,-60,46],[-40,-48,62],[-40,-36,34]].forEach(([x,y,l],i)=>{for(let q=0;q<l;q+=6){g.fillStyle=on(x+q)?[CYAN,PINK,YEL][i]:"#D9CDB8";g.fillRect(x+q,y,5,5)}});
    g.fillStyle=on(30)?YEL:ORG;g.beginPath();g.arc(30,-80,10,0,TAU);g.fill();if(on(30)){g.fillStyle=INK;g.beginPath();g.arc(35,-83,9,0,TAU);g.fill()}g.restore();g.beginPath();g.roundRect(-50,-98,100,72,4);g.stroke();
    if(!done&&p>0){g.save();g.translate(-50+w,-62+Math.sin(t*7)*22);put(g,RED,()=>g.roundRect(-8,-15,16,30,5));g.restore()}},
  docs(g,p){for(const s of [-1,1]){put(g,"#fff",()=>{g.moveTo(0,-22);g.quadraticCurveTo(s*28,-40,s*60,-26);g.lineTo(s*60,-96);g.quadraticCurveTo(s*28,-110,0,-92);g.closePath()});
      g.save();g.lineWidth=4;for(let i=0;i<4;i++){const q=clamp(p*8-(s<0?0:4)-i);if(q){g.strokeStyle=[RED,CYAN,INK,ORG][i];g.beginPath();g.moveTo(s<0?-50:12,-84+i*14);g.lineTo((s<0?-50:12)+38*q,-84+i*14-(s<0?4:-2)*q);g.stroke()}}g.restore()}
    put(g,PUR,()=>{g.moveTo(-64,-22);g.quadraticCurveTo(-28,-34,0,-16);g.quadraticCurveTo(28,-34,64,-22);g.lineTo(64,-4);g.quadraticCurveTo(28,-16,0,0);g.quadraticCurveTo(-28,-16,-64,-4);g.closePath()})},
  test(g,p){put(g,ORG,()=>g.roundRect(-42,-120,84,120,8));put(g,"#fff",()=>g.rect(-32,-106,64,98));put(g,"#C9D3EA",()=>g.roundRect(-16,-126,32,18,5));
    for(let i=0;i<4;i++){const y=-94+i*22,ok=p*4>=i+.9;put(g,ok?GRN:CREAM,()=>g.roundRect(-26,y,13,13,3));g.save();g.lineWidth=4;g.strokeStyle=ok?INK:"#D9CDB8";g.beginPath();g.moveTo(-5,y+7);g.lineTo(24-(i%2)*9,y+7);g.stroke();g.restore()}},
  ship(g,p,t,done,dt){const up=done?Math.pow(Math.max(0,dt-.5),2)*170:0,j=p>.8&&!up?Math.sin(t*50)*1.5:0;put(g,"#C9D3EA",()=>g.roundRect(-44,-12,88,12,4));if(up>900)return;g.translate(j,-14-up);
    if(p>.8||done){const f=24+Math.sin(t*40)*8+(done?22:0);put(g,ORG,()=>{g.moveTo(-14,-10);g.quadraticCurveTo(0,f*1.7,14,-10)});put(g,YEL,()=>{g.moveTo(-6,-10);g.quadraticCurveTo(0,f*.8,6,-10)})}
    for(const s of [-1,1])put(g,RED,()=>{g.moveTo(s*18,-44);g.quadraticCurveTo(s*42,-30,s*36,-4);g.lineTo(s*16,-14);g.closePath()});
    put(g,"#fff",()=>{g.moveTo(-20,-10);g.quadraticCurveTo(-32,-76,0,-126);g.quadraticCurveTo(32,-76,20,-10);g.closePath()});put(g,CYAN,()=>g.arc(0,-68,11,0,TAU));put(g,RED,()=>{g.moveTo(-13,-101);g.quadraticCurveTo(-8,-114,0,-126);g.quadraticCurveTo(8,-114,13,-101);g.closePath()});
    g.fillStyle=GRN;g.fillRect(-10,-20,20*p,6)},
  speed(g,p,t,done){put(g,"#C9D3EA",()=>g.roundRect(-9,-120,18,20,4));put(g,RED,()=>g.arc(0,-50,50,0,TAU));put(g,"#fff",()=>g.arc(0,-50,38,0,TAU));put(g,GRN,()=>{g.moveTo(0,-50);g.arc(0,-50,30,-Math.PI/2,-Math.PI/2+TAU*Math.max(.001,1-p*.8));g.closePath()});
    const a=done?-Math.PI/2+TAU*.2:t*(3+p*9);g.lineWidth=7;g.beginPath();g.moveTo(0,-50);g.lineTo(Math.cos(a)*28,-50+Math.sin(a)*28);g.stroke()},
  data(g,p){const n=3;for(let i=0;i<n;i++){const on=p*n>i+.6,y=-i*34;put(g,on?[CYAN,GRN,YEL][i]:"#fff",()=>{g.moveTo(-42,-30+y);g.lineTo(-42,-10+y);g.bezierCurveTo(-42,6+y,42,6+y,42,-10+y);g.lineTo(42,-30+y)});put(g,on?"#fff":CREAM,()=>g.ellipse(0,-32+y,42,12,0,0,TAU))}},
  build(g,p,t,done,dt){const B=[[-34,0,RED],[0,0,CYAN],[34,0,YEL],[-17,1,GRN],[17,1,PUR],[0,2,ORG]];B.forEach(([x,r,c],i)=>{const q=clamp(p*6.2-i);if(!q)return;const y=-r*33-(1-ease(q))*90;put(g,c,()=>g.roundRect(x-16,y-32,32,32,5));g.fillStyle="rgba(255,255,255,.55)";g.beginPath();g.arc(x-6,y-22,4,0,TAU);g.fill()});
    if(p<.16){g.save();g.setLineDash([7,8]);g.globalAlpha=.5;g.strokeRect(-50,-66,100,66);g.restore()}}
};
const prop=(g,kind,x,y,s,p,t,done,dt=0)=>{g.save();g.translate(x,y);g.fillStyle="rgba(42,34,80,.2)";g.beginPath();g.ellipse(0,0,s*.6,s*.08,0,0,TAU);g.fill();g.scale(s/100,s/100);g.lineWidth=5;g.strokeStyle=INK;g.lineJoin=g.lineCap="round";PROPS[kind](g,p,t,done,dt);g.restore()};

/* POW. A comic star whose size rides a spring. */
class Bursts{
  constructor(){this.a=[];this.bits=[]}
  pow(x,y,text,s=46,fill=pick([YEL,"#fff",CYAN,PINK])){const sp=springs.add(0,0,.2,16);sp[10]=1;sp[6]=14;this.a.push({x,y,text,s,fill,sp,life:0,rot:(Math.random()-.5)*.4,seed:Math.random()*9});if(this.a.length>14)springs.drop(this.a.shift().sp)}
  confetti(x,y,n=90){if(!still.matches)for(let i=0;i<n;i++){const a=-Math.PI/2+(Math.random()-.5)*2.2,v=260+Math.random()*520;this.bits.push({x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,r:4+Math.random()*7,c:pick([RED,CYAN,"#fff",GRN,PUR,ORG]),l:0,q:Math.random()<.5,a:Math.random()*6})}}
  draw(g,dt){for(const b of this.bits){b.l+=dt;b.vy+=900*dt;b.vx*=.99;b.x+=b.vx*dt;b.y+=b.vy*dt;g.fillStyle=b.c;g.strokeStyle=INK;g.lineWidth=2;g.save();g.translate(b.x,b.y);g.rotate(b.a+b.l*7);g.beginPath();b.q?g.arc(0,0,b.r*.7,0,TAU):g.rect(-b.r,-b.r*.5,b.r*2,b.r);g.fill();g.stroke();g.restore()}
    this.bits=this.bits.filter(b=>b.l<2.4);
    for(const b of this.a){b.life+=dt;if(b.life>.75)b.sp[10]=0;const k=Math.max(0,b.sp[2]);star(g,b.x,b.y,b.s*k,b.fill,b.text,b.rot,b.seed)}
    this.a=this.a.filter(b=>b.life<1.25||(springs.drop(b.sp),false))}
}
function star(g,x,y,s,fill,text,rot=0,seed=0){if(s<2)return;g.save();g.translate(x,y);g.rotate(rot);const wide=text&&text.length>3?1.35:1.1,shape=()=>{g.beginPath();for(let i=0;i<22;i++){const a=i/22*TAU,r=s*(i%2?.72:1.12+Math.sin(i*2.7+seed)*.16);g.lineTo(Math.cos(a)*r*wide,Math.sin(a)*r)}g.closePath()};
  g.save();g.translate(s*.09,s*.11);shape();g.fillStyle=INK;g.fill();g.restore();shape();g.fillStyle=fill;g.fill();g.lineWidth=Math.max(2,s*.08);g.strokeStyle=INK;g.lineJoin="round";g.stroke();
  if(text){g.font=`900 ${s*(text.length>5?.42:.54)}px R`;g.textAlign="center";g.textBaseline="middle";g.fillStyle=INK;g.fillText(text,0,s*.03)}g.restore()}

/* A trip is one smooth curve from the current position and speed to the target, with a bounce on top that never stops it.
   Changing target mid-trip keeps speed, height and bounce, so nothing jumps. */
class Actor{
  constructor(face,x,y,s){Object.assign(this,{face,s,x,y,gx:x,gy:y,z:0,vx:0,vy:0,look:0,pose:"",hold:"",h:null,lean:0,stretch:0,key:null,flow:false});this.sq=springs.add(0,0,0,17);this.turn=springs.add(1,0,0,14)}
  to(x,y=this.gy){this.gx=x;this.gy=y}
  put(x,y){this.x=this.gx=x;this.y=this.gy=y;this.h=null;this.z=this.vx=this.vy=this.stretch=0}
  get there(){return !this.h&&Math.abs(this.x-this.gx)<1&&Math.abs(this.y-this.gy)<1}
  jump(k=1){if(!still.matches)this.up=k}
  plan(){const s=this.s,dx=this.gx-this.x,dy=this.gy-this.y,d=Math.hypot(dx,dy),old=this.h,p0=old?old.p%1:0,near=d<s*2.5;
    const hop=d<1?s*.42*(this.up||.5):s*(near&&Math.abs(dy)>s*.4?.5:.3),D=d<1?.72*Math.sqrt(hop/s):clamp(.36+d/(s*8),.42,2.2),n=Math.max(1,Math.round(p0+(near?1-p0:D/.36)));
    this.h={x0:this.x,y0:this.y,vx:this.vx*D,vy:this.vy*D,x:this.gx,y:this.gy,ex:this.flow?dx:0,t:0,D,p0,n,p:p0,H:old?old.H:hop,hop};this.up=0;if(Math.abs(dx)>3)this.turn[8]=dx<0?-1:1}
  move(dt){
    if(still.matches){this.x=this.gx;this.y=this.gy;this.z=0;this.h=null;this.up=0;return}
    const s=this.s;let h=this.h;
    if(h?h.x!==this.gx||h.y!==this.gy:this.up||!this.there){this.plan();h=this.h}
    if(h){h.t+=dt;const u=Math.min(1,h.t/h.D),x=this.x,y=this.y,curve=(a,b,va,vb)=>{const d=b-a;return a+va*u+u*u*u*((10*d-6*va-4*vb)+u*((-15*d+8*va+7*vb)+u*(6*d-3*va-3*vb)))};
      this.x=curve(h.x0,h.x,h.vx,h.ex);this.y=curve(h.y0,h.y,h.vy,0);if(dt){this.vx=(this.x-x)/dt;this.vy=(this.y-y)/dt}
      const p=h.p0+(h.n-h.p0)*u;if(Math.floor(p)>Math.floor(h.p)){this.sq[4]+=2.5+5*h.H/s;h.H=h.n-p<1.2&&h.n>1?h.hop*.6:h.hop}h.p=p;
      const f=u===1?0:p%1;this.z=4*h.H*f*(1-f);this.stretch=-.08*Math.abs(1-2*f)*Math.min(1,h.t/.09,(h.D-h.t)/.09);
      if(u===1){this.h=null;this.z=this.stretch=0;this.x=h.x;this.y=h.y;if(!this.flow)this.vx=0;this.vy=0}}
    else{this.vx=this.vy=0;if(this.look)this.turn[8]=this.look}
    this.lean+=(clamp(this.vx/(s*9),-1,1)*.13-this.lean)*(1-Math.exp(-12*dt))}
  draw(g){const moving=this.h&&Math.abs(this.h.x-this.h.x0)>4;
    buddy(g,{face:this.face,x:this.x,y:this.y,s:this.s,dir:this.turn[0],z:this.z,sq:clamp(this.sq[0]+Math.min(0,this.stretch),-.12,.26),lean:this.lean,pose:moving&&this.pose!=="cheer"?"":this.pose,hold:this.hold,shade:!this.up1})}
  drop(){springs.drop(this.sq);springs.drop(this.turn)}
}
const halftone=(g,x0,y0,x1,y1,gap,size,color)=>{g.fillStyle=color;g.beginPath();let r=0;for(let y=y0;y<y1;y+=gap*.5,r++)for(let x=x0+(r%2)*gap*.5;x<x1;x+=gap){const s=size(x,y);if(s>.4){g.moveTo(x+s,y);g.arc(x,y,s,0,TAU)}}g.fill()};
const label=(g,s,w,font)=>{g.font=font;if(g.measureText(s).width<=w)return s;while(s.length>2&&g.measureText(s+"…").width>w)s=s.slice(0,-1);return s.trimEnd()+"…"};
