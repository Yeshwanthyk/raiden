/* One pretend crew. The hero, the tracks and the Desk all show this same run. */
const KINDS=[["bug",/bug|fix|error|crash|broken|fail/i],["paint",/dark|theme|design|ui\b|css|colou?r|button|page|style|layout/i],["docs",/doc|readme|write|blog|copy|changelog|notes/i],["test",/test|coverage|lint|check|review|ci\b/i],["ship",/ship|deploy|release|launch|publish/i],["speed",/fast|speed|slow|perf|cache|quick/i],["data",/data|db\b|sql|migrat|table|backup|schema/i]];
const YOURS={bug:["The fix changes an old error code. Should I keep the old one?","Keep it","Change it"],paint:["Should dark mode follow the system setting?","Yes","Add a switch"],docs:["People still visit the old page. Should I redirect it?","Redirect it","Leave it"],test:["One test is flaky. Should I fix it or skip it?","Fix it","Skip it"],ship:["Should I ship this now or wait until Monday?","Ship now","Wait"],speed:["Should I cache the results or rewrite the query?","Cache it","Rewrite it"],data:["Can the database go offline for ten minutes?","Yes","No"],build:["Should I write a small patch or rebuild this part?","Small patch","Rebuild"]};
const ITS=[["Which branch?","main"],["Run all the tests?","Yes"],["Edit the config?","Go on"],["Whose code is this?","Ours"],["New file?","No, extend"]];
const cap=s=>s?s[0].toUpperCase()+s.slice(1):s;
const crew={jobs:[],clock:0,captain:"amber",pr:41,asks:[],ready:[],faces:FACES.slice(1),said:"",on:{}};
const emit=(n,...a)=>(crew.on[n]||[]).forEach(f=>f(...a)),hear=(n,f)=>(crew.on[n]??=[]).push(f);
const active=()=>crew.jobs.filter(j=>!j.t1),open=()=>crew.asks.find(a=>!a.answer);
function split(text){return text.replace(/\b(please|can you|could you)\b/gi,"").split(/[,;\n+&]|\band\b|\bthen\b/i).map(s=>s.trim().replace(/[.!?]+$/,"")).filter(s=>s.length>1)}
function give(text){
  const all=split(text);if(!all.length)return false;
  if(!active().length){crew.jobs=[];crew.ready=[]}
  const room=5-crew.jobs.filter(j=>!j.t1).length,list=all.slice(0,room);if(!list.length){emit("say","All five agents are busy. Try again when one finishes.");return true}
  if(crew.jobs.length+list.length>5)crew.jobs=crew.jobs.filter(j=>!j.t1);
  const need=!open()&&!crew.jobs.some(j=>j.yours||j.asked)?Math.random()*list.length|0:-1;
  list.forEach((t,i)=>{const used=crew.jobs.map(j=>j.face),face=crew.faces.find(f=>f!==crew.captain&&!used.includes(f));crew.faces.push(crew.faces.splice(crew.faces.indexOf(face),1)[0]);
    const kind=(KINDS.find(([,r])=>r.test(t))||["build"])[0],len=9+Math.random()*4;
    const j={title:cap(t),kind,face,p:0,len,t0:crew.clock+.7+i*.45,subs:[],asks:[],mine:i===(need+1)%list.length?.28:0,yours:i===need?.5:0,helpAt:[.08+Math.random()*.1].concat(i%2?[]:[.42])};crew.jobs.push(j);emit("job",j)});
  const n=list.length;emit("say",all.length>list.length?"I can run five at once. Starting the first ones.":n===1?"Starting one job.":`Starting ${["","","two","three","four","five"][n]} jobs.`);return true}
function answer(text){const a=open();if(!a)return;a.answer=text;a.t2=crew.clock;a.job.blocked=null;emit("answered",a);emit("say",`I’ll pass that on: “${text}.”`)}
ticks.push(dt=>{
  if(!active().length)return;crew.clock+=dt;const c=crew.clock;
  for(const j of crew.jobs){if(j.t1||c<j.t0)continue;
    for(const s of j.subs)if(!s.t1&&(c>s.end))s.t1=c;
    if(j.blocked){const a=j.blocked;if(a.to==="captain"&&c>a.t+2.2){a.answer=a.reply;a.t2=c;j.blocked=null;emit("answered",a)}continue}
    if(j.here===false)continue;j.p=Math.min(1,j.p+dt/j.len);
    if(j.helpAt.length&&j.p>j.helpAt[0]&&!j.subs.some(q=>!q.t1||c-q.t1<1)){j.helpAt.shift();const f=crew.faces.find(f=>f!==crew.captain&&!crew.jobs.some(q=>q.face===f||q.subs.some(s=>s.face===f&&!s.t1)));if(f){crew.faces.push(crew.faces.splice(crew.faces.indexOf(f),1)[0]);const s={t0:c,end:c+3.2+Math.random()*2,face:f};j.subs.push(s);emit("sub",j,s)}}
    if(j.mine&&j.p>j.mine){j.mine=0;const [q,r]=pick(ITS);j.blocked={job:j,to:"captain",q,reply:r,t:c};j.asks.push(j.blocked);emit("ask",j.blocked)}
    else if(j.yours&&j.p>j.yours){j.yours=0;j.asked=true;const [q,...o]=YOURS[j.kind];j.blocked={job:j,to:"you",q,opts:o,t:c};j.asks.push(j.blocked);crew.asks=[j.blocked];emit("ask",j.blocked)}
    if(j.p>=1&&!j.blocked){j.t1=c;j.pr=++crew.pr;for(const s of j.subs)s.t1??=c;crew.ready.push(j);emit("done",j);if(!active().length)emit("all")}
  }});

/* Hero: the stage. */
const stage=$("#stage"),hero=stage.parentElement,bubble=$("#bubble"),bursts=new Bursts();
let actors=[],W=0,H=0,K=1,ready=false,mouse={x:-999,y:-999},stack=[],bubbleKey="";
const captain=new Actor("amber",0,0,200),spots=new Map();
const ground=()=>H-(W<820?64:78),phone=()=>W<820;
function place(first){K=phone()?.62:clamp(W/1400,.72,1.12);captain.s=phone()?138:clamp(Math.min(W*.165,H*.3),150,250);
  captain.gx=phone()?W*.76:W*.8;captain.gy=ground()-34*K-8;captain.look=-1;captain.x=captain.gx;captain.y=captain.gy;if(first){captain.put(captain.gx,captain.gy)}
  const live=crew.jobs.filter(j=>!j.seed),n=live.length,rows=phone()&&n>2?2:1;live.forEach((j,i)=>{const per=rows===2?Math.ceil(n/2):n,r=rows===2&&i>=per?1:0,c=r?i-per:i,m=r?n-per:per,x0=W*(phone()?.05:.045),x1=phone()?W*.56:captain.gx-captain.s*.75;
    const o=spots.get(j)||{};o.w=(x1-x0)/m;o.x=x0+o.w*(c+.5);o.y=ground()+18*K-(rows===2&&!r?150*K+44:0);o.s=Math.min(phone()?74:150*K,o.w*.46);o.a=Math.min(phone()?68:112*K,o.w*.47);const half=Math.min(o.w*.25,o.s*.62+4);o.px=o.x+half;o.ax=o.x-half;spots.set(j,o)})}
const say=(html,key=html)=>{if(key===bubbleKey)return;bubbleKey=key;bubble.innerHTML=html;bubble.classList.remove("pop");void bubble.offsetWidth;bubble.classList.add("pop")};
const esc=s=>s.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
const options=a=>`<div class="opts">${a.opts.map(o=>`<button type="button" data-a="${esc(o)}">${esc(o)}</button>`).join("")}</div>`;
document.addEventListener("click",e=>{const b=e.target.closest("[data-a]");if(b)answer(b.dataset.a)});
const roam=a=>{a.role="roam";a.job=null;a.hold="";a.pose="";a.key=-1;a.up1=false;a.look=0;a.sub=null};
const enlist=(face,s)=>{let a=actors.find(a=>a.face===face);if(!a){a=new Actor(face,-s,ground()+18*K,s);actors.push(a)}a.s=s;return a};
hear("say",t=>say(esc(t)));
const TOP={bug:66,paint:106,docs:98,test:126,speed:120,data:112};
hear("job",j=>{place();const o=spots.get(j),a=enlist(j.face,o.a);if(a.role==="sub"||a.role==="roam")a.h||(a.y=a.gy);j.here=false;Object.assign(a,{role:"thread",job:j,pose:"",hold:"",key:null,up1:false,look:1});captain.pose="point";captain.until=T+1.6;o.born=T;a.to(o.ax,o.y)});
/* A helper hops up on the thing being worked on. Only one shows per job. */
hear("sub",(j,s)=>{const o=spots.get(j);if(!o||!TOP[j.kind]||actors.some(a=>a.role==="sub"&&a.job===j))return;const a=enlist(s.face,o.a*.62);Object.assign(a,{role:"sub",job:j,sub:s,pose:"",hold:"",look:-1,leg:0,key:-1,up1:false});a.to(o.px-o.s*.75,o.y+6)});
hear("ask",a=>{const r=actors.find(x=>x.job===a.job&&x.role==="thread");if(r){r.pose="think"}
  if(a.to==="you"){say(`<small>${esc(a.job.title)}</small>${esc(a.q)}${options(a)}`)}else say(`<small>${esc(a.job.title)}: ${esc(a.q)}</small>${esc(a.reply)}.`)});
hear("answered",a=>{const r=actors.find(x=>x.job===a.job&&x.role==="thread");if(r){r.pose="";r.jump()}});
hear("done",j=>{const r=actors.find(x=>x.job===j&&x.role==="thread"),o=spots.get(j);o.done=T;if(show.on)bursts.pow(o.px,o.y-o.s*.8,{bug:"SPLAT!",ship:"WHOOSH!",paint:"TA-DA!",speed:"ZOOM!",test:"PASS!"}[j.kind]||"DONE!",54*K+10);
  if(r){r.role="back";r.pose="";r.hold="pr";r.to(captain.gx-captain.s*.52-r.s*.5,o.y+8*K)}
  for(const a of actors)if(a.role==="sub"&&a.job===j)roam(a)});
hear("all",()=>{const n=crew.ready.length;setTimeout(()=>{say(n===1?"One pull request is ready to review.":`${["","","Two","Three","Four","Five"][n]||n} pull requests are ready to review.`);captain.pose="cheer";captain.until=T+3.5;captain.jump(.5);if(show.on)bursts.confetti(captain.x,captain.y-captain.s,110);for(const a of actors)if(a.role==="home"){a.pose="cheer";a.until=T+3;a.jump(.6+Math.random()*.5)}},still.matches?0:1300)});
ticks.push(dt=>{if(!ready)return;
  if(captain.until&&T>captain.until){captain.pose="";captain.until=0}captain.face=crew.captain;captain.move(dt);
  for(const a of actors){const o=a.job&&spots.get(a.job);
    if(a.until&&T>a.until){a.until=0;a.pose=""}
    if(a.role==="thread"&&o){a.s=o.a;const b=a.job.blocked;if(b&&b.to==="you")a.to(captain.gx-captain.s*.52-a.s*.5,o.y+8*K);else a.to(o.ax,o.y);
      a.look=1;if(b)a.pose="think";else if(a.there){a.job.here=true;a.pose="type";a.beat=(a.beat??Math.random()*2)+dt;if(a.beat>3.4&&!still.matches){a.beat=-Math.random()*2;if(show.on)bursts.pow(o.px+(Math.random()-.5)*o.s*.5,o.y-o.s*(.75+Math.random()*.4),pick({bug:["POW!","BAM!"],paint:["SPLISH","SWOOSH"],docs:["TAP TAP","CLACK"],test:["TICK!","DING!"]}[a.job.kind]||["ZAP!","CLACK"]),22*K+8)}}else{a.pose="";a.job.here=still.matches}}
    if(a.role==="sub"&&o){if(a.sub.t1)roam(a);else if(a.there){if(!a.leg){a.leg=1;a.up1=true;a.key=o.y+1;a.to(o.px,o.y-TOP[a.job.kind]*o.s/100)}else{a.leg+=dt;if(a.leg>1.9){a.leg=1;a.jump(.7)}}}}
    if(a.role==="back"&&a.there){stack.push({pr:a.job.pr,t:T,x:a.x,y:a.y-a.s*.2});if(stack.length>6)stack.shift();a.hold="";a.role="home";a.look=1;if(o)a.to(o.ax,o.y)}
    if(a.role==="home"&&!o)roam(a);
    if(a.role==="roam"){a.to(-a.s*1.2,ground()+18*K);if(a.there)a.gone=true}
    if(a.role==="idle"){if(active().length)roam(a);else if((a.wait-=dt)<0){a.wait=2.5+Math.random()*4;a.jump(.5+Math.random()*.5);if(Math.random()<.4){a.pose=pick(["wave","cheer"]);a.until=T+1.4}}}
    /* Anyone passing through goes behind whoever is working. */
    if(o&&["thread","home","back"].includes(a.role))a.key=a.there?null:-1;
    a.move(dt)}
  if(actors.some(a=>a.gone))actors=actors.filter(a=>!a.gone||(a.drop(),false))});
function idleCrew(){const n=phone()?3:5,s=phone()?62:104*Math.min(1,K+.05);["blaze","cyan","emerald","witch","mecha"].slice(0,n).forEach((f,i)=>{const a=new Actor(f,W*(phone()?.12+i*.17:.09+i*.125),ground()+18*K,s);Object.assign(a,{role:"idle",wait:.5+i*.45,look:i%2?-1:1});if(i===1){a.pose="wave";a.until=T+3}actors.push(a)})}
let bw=0;
const show=scene(stage,(g,w,h,dt)=>{
  if(w!==W||h!==H){W=w;H=h;place(!ready);if(!ready){ready=true;idleCrew();say("What should we work on?")}}
  const f=ground()-26,cx=captain.x,cy=captain.y-captain.s*.7;
  g.fillStyle="#FFD955";for(let i=0;i<18;i+=2){const a=i/18*TAU,r=w*1.3;g.beginPath();g.moveTo(cx,cy);g.lineTo(cx+Math.cos(a)*r,cy+Math.sin(a)*r);g.lineTo(cx+Math.cos(a+TAU/18)*r,cy+Math.sin(a+TAU/18)*r);g.fill()}
  halftone(g,0,f-h*.42,w,f,26,(x,y)=>{const k=1-(f-y)/(h*.42),m=clamp(1-Math.hypot(x-mouse.x,y-mouse.y)/130);return k*8.5+noise(x*.006+T*.12,y*.008,3)*7*k+m*9-1.5},ORG);
  g.fillStyle=RED;g.fillRect(-9,f,w+18,h);halftone(g,0,f+12,w,h+14,26,(x,y)=>2+(y-f)*.045,"#E23F3C");g.lineWidth=5;g.strokeStyle=INK;g.beginPath();g.moveTo(-9,f);g.lineTo(w+9,f);g.stroke();
  const bx=captain.gx,by=captain.gy,b=captain.s*.52,ph=ground()+16*K-by+18*K;g.fillStyle=CYAN;g.beginPath();g.roundRect(bx-b,by-8,b*2,ph,10);g.fill();g.stroke();g.fillStyle=INK;g.font=`900 ${ph*.42}px R`;g.textAlign="center";g.textBaseline="middle";g.fillText("CAPTAIN",bx,by-8+ph*.54);
  const L=[];
  for(const [j,o] of spots){if(!crew.jobs.includes(j)){spots.delete(j);continue}L.push([o.y,()=>{const k=ease((T-o.born)*2.5||(still.matches?1:0));prop(g,j.kind,o.px,o.y,o.s*k,j.p,T,!!j.t1,o.done!==undefined?(still.matches?1:T-o.done):0)}])}
  for(const a of actors)L.push([a.key??a.y,()=>a.draw(g)]);L.push([captain.y,()=>captain.draw(g)]);L.sort((a,b)=>a[0]-b[0]).forEach(l=>l[1]());
  for(const [j,o] of spots){const fs=phone()?12:15,t=label(g,j.title,o.w-22,`900 ${fs}px R`),tw=g.measureText(t).width+20,y=o.y+(phone()?20:24);g.fillStyle=j.t1?GRN:j.blocked?YEL:"#fff";g.strokeStyle=INK;g.lineWidth=3;g.beginPath();g.roundRect(o.x-tw/2,y-fs*.85,tw,fs*1.75,fs);g.fill();g.stroke();g.fillStyle=INK;g.textAlign="center";g.textBaseline="middle";g.fillText(t,o.x,y+1)}
  stack.forEach((s,i)=>{const k=ease((T-s.t)*1.8),x1=captain.x+captain.s*.62+(phone()?-6:10),y1=captain.gy+34*K-i*17*K,x=s.x+(x1-s.x)*k,y=s.y+(y1-s.y)*k-Math.sin(k*Math.PI)*90;g.save();g.translate(x,y);g.rotate((1-k)*5+(i%2?.05:-.05));g.scale(K,K);g.fillStyle=GRN;g.strokeStyle=INK;g.lineWidth=3;g.beginPath();g.roundRect(-34,-10,68,20,5);g.fill();g.stroke();g.fillStyle=INK;g.font="900 13px R";g.fillText("PR "+s.pr,0,1);g.restore()});
  for(const a of actors){const b=a.job?.blocked;if(b&&a.role==="thread")star(g,a.x,a.y-a.s*1.42-a.z,24*K+8+Math.sin(T*6)*2,b.to==="you"?RED:"#fff","?")}
  bursts.draw(g,dt);
  const half=bubble.offsetWidth/2,bubx=clamp(captain.x-captain.s*.12,half+14,w-half-14);bubble.style.left=bubx+"px";bubble.style.top=captain.gy-captain.s*1.24-26-captain.z+"px";
});
hero.addEventListener("pointermove",e=>{const r=stage.getBoundingClientRect();mouse={x:e.clientX-r.left,y:e.clientY-r.top}});
hero.addEventListener("pointerleave",()=>mouse={x:-999,y:-999});
hero.addEventListener("pointerdown",e=>{if(e.target.closest("form,button,a,.bubble"))return;const r=stage.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;
  const a=[captain,...actors].map(a=>[Math.hypot(a.x-x,(a.y-a.s*.7-y)*.8)/a.s,a]).sort((p,q)=>p[0]-q[0])[0];
  if(a&&a[0]<.75){a[1].jump(1);bursts.pow(a[1].x+a[1].s*.5,a[1].y-a[1].s*1.25,({amber:"WOOF!",emerald:"RIBBIT",wolf:"AWOO!",tiger:"RAWR!",mecha:"BEEP!",owl:"HOOT!",falcon:"SCREE!",cyan:"CHOMP",witch:"POOF!"})[a[1].face]||"HEY!",40)}
  else if(!e.target.closest(".say"))bursts.pow(x,y,pick(["POP!","ZAP!","BOOP"]),34)});
$("#send").addEventListener("submit",e=>{e.preventDefault();const i=e.target.elements[0];if(give(i.value))i.blur();else say("Type a job first.");poke()});
for(const t of ["Make search faster and ship it","Migrate the database, write the changelog"]){const b=document.createElement("button");b.type="button";b.textContent=t;b.onclick=()=>{$("#send").elements[0].value=t;give(t);poke()};$("#ideas").append(b)}

/* Tracks: the same run, over time, drawn like a metro map. The first job takes the bottom lane, so no line ever crosses another. */
const RAIL=[RED,CYAN,GRN,ORG,PINK];
crew.clock=30;for(const [t,f,a,b,ask] of [["Speed up CI","owl",20.6,26.6,1],["Tidy the settings page","kitsune",22.4,28.8]])crew.jobs.push({title:t,kind:"speed",face:f,p:1,t0:a,t1:b,pr:++crew.pr,subs:ask?[]:[{t0:a+1.4,t1:b-1.4,face:"wolf"}],asks:ask?[{t:a+3.2,t2:a+4,to:"captain",q:"",answer:"Yes"}]:[],seed:true}),crew.ready.push(crew.jobs.at(-1));
spots.clear();let past=[],run=crew.jobs;
hear("job",()=>{if(crew.jobs.length===1)past=past.concat(run);run=crew.jobs});
scene($("#tracks"),(g,w,h,dt)=>{
  const small=w<560,S=small?42:54,nowX=w-(small?46:64),v=small?34:56,c=crew.clock,X=t=>nowX-(c-t)*v,top=S+18,R=small?12:18,drop=small?26:30,fs=small?12:14,n=crew.jobs.length,gap=Math.min(190,(h-top-56)/Math.max(n,1));
  past=past.filter(j=>X(j.t1)>-40);
  const line=(lw,col,f)=>{g.lineWidth=lw;g.strokeStyle=col;g.beginPath();f();g.stroke()};
  const pill=(s,x,y,col)=>{g.font=`900 ${fs}px R`;const tw=g.measureText(s).width+20;g.fillStyle=col;g.strokeStyle=INK;g.lineWidth=5;g.beginPath();g.roundRect(x-tw/2,y-fs*.95,tw,fs*1.9,fs*.95);g.stroke();g.fill();g.fillStyle=INK;g.textAlign="center";g.textBaseline="middle";g.fillText(s,x,y+1)};
  g.lineCap=g.lineJoin="round";
  for(const j of [...past,...crew.jobs]){const i=crew.jobs.indexOf(j);if(i>=0){const y=top+gap*(n-i);j.ly=j.ly===undefined?y:j.ly+(y-j.ly)*(1-Math.exp(-7*dt));j.col=RAIL[i%5]}
    if(c<=j.t0)continue;
    const y=top+(j.ly-top)*ease((c-j.t0)/.8),x0=X(j.t0),x1=j.t1?X(j.t1):nowX,busy=j.subs.find(q=>!q.t1),hx=nowX-S*1.05;
    for(const q of j.subs){const a=X(q.t0),b=q.t1?Math.min(X(q.t1),x1-(j.t1?50:0)):hx;if(b<a+12)continue;const r=Math.min(R*.7,(b-a)/2),yb=y+drop;line(4,j.col,()=>{g.moveTo(a,y);g.arcTo(a,yb,a+r,yb,r);if(q.t1){g.arcTo(b,yb,b,y,r);g.lineTo(b,y)}else g.lineTo(b,yb)})}
    const r=Math.max(0,Math.min(R,(y-top)/2,x1-x0));line(small?6:8,j.col,()=>{g.moveTo(x0,top);g.arcTo(x0,y,x0+r,y,r);g.lineTo(x1,y)});
    const stop=j.t1?x1-36:(busy?hx-S*.4:nowX-S*.6),tx=Math.max(x0+R,28);g.font=`900 ${small?14:17}px R`;
    const name=label(g,j.title,small?170:260,g.font),fit=clamp((stop-tx-g.measureText(name).width)/24);
    if(fit){g.globalAlpha=fit;g.fillStyle=CREAM;g.textAlign="left";g.textBaseline="alphabetic";g.fillText(name,tx,y-(small?17:21));g.globalAlpha=1}
    for(const a of j.asks){const you=a.to==="you",col=you?"#fff":YEL;if(!a.answer){star(g,Math.min(X(a.t),nowX-S*(busy?1.9:1)),y,small?15:18,col,"?");continue}
      const s=label(g,(you?"You: ":"Captain: ")+a.answer,small?150:200,`900 ${fs}px R`),half=g.measureText(s).width/2+10;pill(s,Math.min(X(a.t),stop-half),y,col)}
    if(j.t1)pill("PR "+j.pr,x1,y,GRN);
    else{if(busy&&X(busy.t0)<hx-12)buddy(g,{face:busy.face,x:hx,y:y+drop+S*.22,s:S*.55,pose:"type",shade:false});buddy(g,{face:j.face,x:nowX,y:y+S*.42,s:S,pose:j.blocked?"think":"type",shade:false})}}
  line(small?8:10,YEL,()=>{g.moveTo(-9,top);g.lineTo(nowX,top)});
  buddy(g,{face:crew.captain,x:nowX,y:top+S*.5,s:S*1.3,pose:active().length?"type":"",shade:false});
  /* Lines fade out on the left instead of being cut off. */
  const f=g.createLinearGradient(0,0,26,0);f.addColorStop(0,"#000");f.addColorStop(1,"transparent");g.globalCompositeOperation="destination-out";g.fillStyle=f;g.fillRect(0,0,26,h);g.globalCompositeOperation="source-over";
});

/* Desk: only what needs you. */
const desk=$("#desk"),face=f=>{const i=FACES.indexOf(f);return `background-image:url(${heads.src});background-position:${i%5*25}% ${(i/5|0)*50}%`};
desk.innerHTML=`<h3>Desk</h3><div class="now" aria-live="polite"></div><form class="tell"><input maxlength="160" autocomplete="off"><button>Go!</button></form>`;
const now=desk.querySelector(".now"),dform=desk.querySelector("form");
function drawDesk(){const a=open(),n=active().length,i=dform.elements[0];i.placeholder=a?"Or type an answer":"Give the Captain a job";i.setAttribute("aria-label",i.placeholder);dform.elements[1].textContent=a?"Send":"Go!";
  const list=crew.ready.slice(-3).map(j=>`<li><b>PR ${j.pr}</b>${esc(j.title)}</li>`).join("");
  now.innerHTML=a?`<div class="from"><span class="face" style="${face(a.job.face)}"></span>${esc(a.job.title)}</div><div class="q pop">${esc(a.q)}</div>${options(a)}`:`<div class="q">${crew.ready.length?"Ready to review":"No questions or pull requests yet."}</div><ul>${list}</ul>`}
for(const e of ["job","ask","answered","done"])hear(e,drawDesk);
dform.addEventListener("submit",e=>{e.preventDefault();const i=e.target.elements[0],t=i.value.trim();if(!t)return;open()?answer(cap(t.replace(/[.!?]+$/,""))):give(t);i.value="";drawDesk();poke()});
