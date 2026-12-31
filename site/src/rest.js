/* Automations: four weeks of mornings. A runner checks each day; news wakes it. */
const DAY=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],LONG=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
const cells=$("#cells"),walk=$("#walk"),bangs=new Bursts(),plans=[];let plan,at=0,pause=0,runs=0,quiet=0;
$(".days").innerHTML=DAY.map(d=>`<div>${d}</div>`).join("");
const GATES={commit:["a commit","#5BD79A"],error:["an error",RED],news:["a change",PUR]};
function parse(t){const s=t.toLowerCase();let days=LONG.map((d,i)=>s.includes(d)||new RegExp(`\\b${d.slice(0,3)}s?\\b`).test(s)?i:-1).filter(i=>i>=0);
  if(/weekday/.test(s))days=[0,1,2,3,4];if(/weekend/.test(s))days=[5,6];if(!days.length)days=/week/.test(s)?[0]:[0,1,2,3,4,5,6];
  const m=s.match(/\bat (\d{1,2})(?::(\d\d))?\s*(am|pm)?/);let h=m?+m[1]:9;if(m&&m[3]==="pm"&&h<12)h+=12;if(m&&m[3]==="am"&&h===12)h=0;if(h>23)h=9;
  const gate=/error|fail|crash|broke/.test(s)?"error":/commit|main|branch|push|merge/.test(s)?"commit":/\b(if|when|only|new|unless|changed?)\b/.test(s)?"news":null;
  let name=t.replace(/\b(every|each)\s+(weekday|weekend|week|day|morning|evening|night|\w+day)s?( and \w+days?)?\b|\b(daily|weekly)\b|\bat \d{1,2}(:\d\d)?\s*(am|pm)?/gi,"").replace(/^[\s,]+|[\s,.]+$/g,"").replace(/\s+,/g,",");
  return{text:t,name:cap(name||"Check in"),days,h,min:m?.[2]||"00",gate,news:new Set(),out:{}}}
function addPlan(t,seed=[]){const p=parse(t);if(!p.gate)seed=[];seed.forEach(d=>p.news.add(d));plans.push(p);if(plans.length>5)plans.splice(3,1);return p}
function choose(p){plan=p;restart();$("#autos").replaceChildren(...plans.map(q=>{const b=document.createElement("button");b.type="button";b.textContent=q.name;b.setAttribute("aria-pressed",q===p);b.onclick=()=>{choose(q);poke()};return b}))}
function restart(){at=0;pause=.5;runs=quiet=0;plan.out={};plan.pending=false;if(walker){walker.put(-60,walker.y);walker.out=0}paintCells()}
let walker=null;
for(let i=0;i<28;i++){const b=document.createElement("button");b.type="button";b.innerHTML=`<span>${i+1}</span>`;b.onclick=()=>{if(!plan.gate){tally("This automation runs every time, so it doesn’t check for changes.");return}plan.news.has(i)?plan.news.delete(i):plan.news.add(i);paintCells();tallyNow()};cells.append(b)}
function paintCells(){[...cells.children].forEach((b,i)=>{const on=plan.days.includes(i%7);b.className=on?"":"off";b.setAttribute("aria-label",`Day ${i+1}, ${LONG[i%7]}${on?", checks":""}${plan.news.has(i)?", "+GATES[plan.gate][0]:""}`)})}
const tally=t=>{$("#tally").textContent=t},plural=(n,s)=>`${n} ${s}${n===1?"":"s"}`;
const tallyNow=()=>tally(`${LONG&&plan.days.length===7?"Every day":plan.days.length===5&&!plan.days.includes(5)?"Weekdays":plan.days.map(d=>DAY[d]).join(", ")} at ${plan.h}:${plan.min}. `+(runs+quiet?`${plural(runs,"run")}, ${plural(quiet,"skipped day")}.`:""));
scene(walk,(g,w,h,dt)=>{
  const r=walk.getBoundingClientRect(),box=i=>{const q=cells.children[i].getBoundingClientRect();return{x:q.left-r.left,y:q.top-r.top,w:q.width,h:q.height}},b0=box(0),S=clamp(b0.w*.62,38,92);
  if(!walker){walker=new Actor("cyan",-60,b0.y+b0.h-6,S);walker.look=1;walker.flow=true}walker.s=S;
  plan.news.forEach(i=>{const b=box(i),x=b.x+b.w-b.w*.2,y=b.y+b.h*.24,q=b.w*.09+3;g.save();g.translate(x,y);g.rotate(Math.sin(T*3+i)*.15);g.fillStyle=GATES[plan.gate][1];g.strokeStyle=INK;g.lineWidth=3;g.beginPath();plan.gate==="error"?(g.moveTo(0,-q),g.lineTo(q,q*.8),g.lineTo(-q,q*.8),g.closePath()):plan.gate==="commit"?g.arc(0,0,q*.8,0,TAU):g.rect(-q*.8,-q*.8,q*1.6,q*1.6);g.fill();g.stroke();g.restore()});
  for(const i in plan.out){const b=box(+i),x=b.x+b.w/2,y=b.y+b.h*.56,o=plan.out[i];if(o.run)star(g,x,y,b.w*.26*ease((T-o.t)*4||1),YEL,b.w>90?"RAN!":"!",-.08,+i);else{g.fillStyle=INK;g.beginPath();g.arc(x,y,4.5,0,TAU);g.fill()}}
  if(pause>0)pause-=dt;
  else if(walker.out){if(walker.there){walker.out=0;walker.put(-S,box(at).y+b0.h-7)}}
  else if(at<28){const b=box(at);if(walker.s!==walker.was){walker.was=walker.s;walker.put(walker.x,b.y+b.h-7)}walker.to(b.x+b.w*.5,b.y+b.h-7);
    if(walker.there||still.matches){if(plan.news.has(at))plan.pending=true;if(plan.days.includes(at%7)){const run=!plan.gate||plan.pending;plan.out[at]={run,t:T};if(run){runs++;plan.pending=false;walker.pose="cheer";walker.until=T+.8;walker.jump(.8);pause=.95;bangs.confetti(b.x+b.w/2,b.y+b.h/2,12)}else{quiet++}tallyNow()}
      at++;if(at%7===0&&at<28){walker.out=1;walker.to(w+S,b.y+b.h-7)}if(at===28)pause=4}}
  else restart();
  if(walker.until&&T>walker.until){walker.until=0;walker.pose=""}walker.move(dt);walker.draw(g);bangs.draw(g,dt)});
addPlan("Every weekday at 9, run the tests if main changed",[0,8,17]);addPlan("Every day at 7, look into new errors",[4,12,13]);addPlan("Every Monday at 10, write the release notes");choose(plans[0]);
$("#auto").addEventListener("submit",e=>{e.preventDefault();const i=e.target.elements[0],t=i.value.trim()||i.placeholder;choose(addPlan(t,[2,9,18]));i.value="";poke()});

/* Places it runs. */
const PLACES=[["Laptop","Use the Mac app, a browser or the terminal. You don’t need a cloud account."],["Phone","Read and reply from an iPhone, iPad or Android phone."],["Cloud","Run raiden on your own Cloudflare account and work continues with your laptop closed."],["Boxes","Give a chat its own Linux machine. Its files stay between messages."],["Models","Use ChatGPT, Claude, Bedrock or Ollama."],["Tools","Connect GitHub, Slack, Linear, Notion or another MCP server."]];
const THING=[
  (g,t)=>{put(g,"#C9D3EA",()=>g.roundRect(-46,-78,92,66,8));put(g,INK,()=>g.roundRect(-38,-70,76,50,4));put(g,"#fff",()=>g.roundRect(-62,-14,124,14,6));g.font="900 24px R";g.textAlign="left";g.fillStyle=GRN;g.fillText("›"+(t*2%2<1?"_":""),-28,-38)},
  (g,t)=>{put(g,"#fff",()=>g.roundRect(-30,-112,60,112,12));put(g,YEL,()=>g.roundRect(-22,-100,44,82,4));for(let i=0;i<3;i++)put(g,[RED,CYAN,GRN][i],()=>g.roundRect(i%2?-6:-16,-92+i*25,24,15,6));g.fillStyle=INK;g.beginPath();g.arc(0,-9,3.5,0,TAU);g.fill()},
  (g,t)=>{g.translate(0,-22+Math.sin(t*1.7)*5);const c=()=>{g.moveTo(-46,0);g.arc(-42,-24,24,Math.PI*.6,Math.PI*1.5);g.arc(-6,-48,34,Math.PI*1.05,Math.PI*1.85);g.arc(40,-26,26,Math.PI*1.4,Math.PI*.5);g.closePath()};put(g,ORG,c);g.fillStyle="#FFC98A";g.beginPath();g.arc(-16,-58,8,0,TAU);g.fill()},
  (g,t)=>{put(g,ORG,()=>g.roundRect(-48,-84,96,84,6));put(g,"#FFC98A",()=>g.rect(-12,-84,24,84));put(g,"#fff",()=>g.roundRect(-34,-40,68,24,5));g.fillStyle=INK;g.font="900 17px R";g.textAlign="center";g.fillText("~/you",0,-23)},
  (g,t)=>{const n=t/2.8|0,u=t/2.8-n,dy=74*(1-ease(clamp(u*6))*(1-ease(clamp(u*6-5)))),[name,col]=[["GPT",GRN],["Claude",ORG],["Llama","#FF9DB5"]][n%3];
    g.save();g.beginPath();g.rect(-60,-130,120,90);g.clip();g.translate(0,dy);put(g,col,()=>g.roundRect(-37,-112,74,90,7));for(const x of [-14,0,14]){g.beginPath();g.moveTo(x,-104);g.lineTo(x,-96);g.stroke()}
    put(g,"#fff",()=>g.roundRect(-32,-86,64,30,4));g.fillStyle=INK;g.font="900 15px R";g.textAlign="center";g.fillText(name,0,-65.5);g.restore();
    put(g,PUR,()=>g.roundRect(-54,-44,108,44,10));g.lineWidth=6;g.beginPath();g.moveTo(-40,-42);g.lineTo(40,-42);g.stroke();g.lineWidth=4;put(g,"#fff",()=>{g.roundRect(-38,-23,20,7,2)});put(g,YEL,()=>g.arc(14,-19,6,0,TAU));put(g,RED,()=>g.arc(34,-19,6,0,TAU))},
  (g,t)=>{const w=Math.sin(t*2.4)*4;g.lineWidth=9;g.beginPath();g.moveTo(0,-40);g.bezierCurveTo(0,8,-52,8,-52,-28);g.stroke();g.lineWidth=5;for(const s of [-1,1])put(g,"#C9D3EA",()=>g.roundRect(s*15-6,-112+w,12,30,4));put(g,RED,()=>{g.moveTo(-34,-86+w);g.lineTo(34,-86+w);g.lineTo(34,-62+w);g.quadraticCurveTo(30,-36+w,0,-36+w);g.quadraticCurveTo(-30,-36+w,-34,-62+w);g.closePath()})}];
let spot=0,team=null;const boom=new Bursts(),lift=PLACES.map(()=>springs.add(0,0,0,9));
const go=(i,first)=>{spot=i;$("#where").textContent=PLACES[i][1];[...$("#places").children].forEach((b,k)=>b.setAttribute("aria-pressed",k===i));lift.forEach((s,k)=>s[8]=k===i?1:0);if(team&&!first)team.arrive=true};
PLACES.forEach(([n],i)=>{const b=document.createElement("button");b.type="button";b.textContent=n;b.onclick=()=>{go(i);poke()};$("#places").append(b)});go(0,true);
scene($("#street"),(g,w,h,dt)=>{const pad=60;w-=pad*2;g.translate(pad,0);const cols=w<700?3:6,cw=w/cols,rh=h/(6/cols),pos=i=>({x:cw*(i%cols+.5),y:rh*((i/cols|0)+1)-54}),S=Math.min(cw*.74,165);
  halftone(g,-pad,0,w+pad,h,30,(x,y)=>(3+noise(x*.005+T*.08,y*.007,8)*5)*clamp(Math.min(y/140,(h-y)/50,(x+pad)/120,(w+pad-x)/120)),"#3BA5B8");
  const p=pos(spot);if(!team){team=["amber","kitsune","panda"].map((f,i)=>{const a=new Actor(f,p.x-S*.2-i*46,p.y+6+i*8,60);a.look=1;return a})}
  PLACES.forEach((_,i)=>{const q=pos(i),k=S*(.82+.24*lift[i][0]);g.save();g.translate(q.x,q.y);g.fillStyle="rgba(42,34,80,.2)";g.beginPath();g.ellipse(0,0,k*.55,k*.07,0,0,TAU);g.fill();g.scale(k/100,k/100);g.rotate(Math.sin(T*5)*.03*lift[i][0]);g.lineWidth=5;g.strokeStyle=INK;THING[i](g,T);g.restore()});
  team.forEach((a,i)=>{a.s=clamp(S*(i?.42:.5),38,80);a.to(p.x+(i===0?-S*.68:i===1?-S*.68-a.s*.8:S*.68),p.y+8+i*5);a.look=i===2?-1:1;a.pose=a.there?(i===0?"point":"wave"):"";if(i===0)a.pose=a.there?"wave":""});
  if(team.arrive&&team[0].there){team.arrive=false;team.forEach(a=>a.jump(.8));boom.pow(p.x+S*.2,p.y-S*1.12,pick(["HI!","HOP!","TA-DA!","ZIP!"]),40)}
  [...team].reverse().forEach(a=>{a.move(dt);a.draw(g)});boom.draw(g,dt)});

/* Your Captain, in about five thousand dots, each on its own spring. */
const dotsEl=$("#dots"),swarm=new Springs(),GRID=84,MAXN=5600,D=[];let gl,prog,buf,seat=null,ptr=null;
const pos4=new Float32Array(MAXN*6),want=new Float32Array(MAXN*3),have=new Float32Array(MAXN*3);
function portrait(f){const i=FACES.indexOf(f),c=document.createElement("canvas");c.width=c.height=GRID;const q=c.getContext("2d");q.imageSmoothingQuality="high";q.drawImage(heads,i%5*192+1,(i/5|0)*192+1,190,190,0,0,GRID,GRID);const d=q.getImageData(0,0,GRID,GRID).data,out=[];
  for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++){const o=(y*GRID+x)*4;if(d[o+3]>120)out.push([(x+.5)/GRID,(y+.5)/GRID,d[o]/255,d[o+1]/255,d[o+2]/255])}return out}
function seatDots(f){const p=portrait(f).slice(0,MAXN);for(let i=p.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[p[i],p[j]]=[p[j],p[i]]}
  for(let i=0;i<MAXN;i++){const s=D[i],q=p[i]||p[i%p.length];s[8]=q[0];s[9]=q[1];s[10]=p[i]?1:0;const a=Math.random()*TAU,v=1+Math.random()*4;s[4]+=Math.cos(a)*v;s[5]+=Math.sin(a)*v;want.set([q[2],q[3],q[4]],i*3)}seat=f}
document.addEventListener("heads",()=>{for(let i=0;i<MAXN;i++)D.push(swarm.add(Math.random(),Math.random(),0,4+Math.random()*7));
  gl=dotsEl.getContext("webgl",{premultipliedAlpha:true,antialias:false});if(!gl)return;
  const sh=(t,s)=>{const o=gl.createShader(t);gl.shaderSource(o,s);gl.compileShader(o);return o};prog=gl.createProgram();
  gl.attachShader(prog,sh(gl.VERTEX_SHADER,"attribute vec3 p;attribute vec3 c;uniform float s;varying vec3 k;varying float r;void main(){gl_Position=vec4(p.xy*2.-1.,0,1);gl_Position.y*=-1.;gl_PointSize=p.z*s+2.;r=p.z*s+2.;k=c;}"));
  gl.attachShader(prog,sh(gl.FRAGMENT_SHADER,"precision mediump float;varying vec3 k;varying float r;void main(){float d=length(gl_PointCoord-.5)*r;float a=1.-smoothstep(r*.5-1.6,r*.5-.4,d);gl_FragColor=vec4(k*a,a);}"));
  gl.linkProgram(prog);gl.useProgram(prog);buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);const a=gl.getAttribLocation(prog,"p"),c=gl.getAttribLocation(prog,"c");gl.enableVertexAttribArray(a);gl.enableVertexAttribArray(c);gl.vertexAttribPointer(a,3,gl.FLOAT,false,24,0);gl.vertexAttribPointer(c,3,gl.FLOAT,false,24,12);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  seatDots(crew.captain);have.set(want);
  scene(dotsEl,(_,w,h,dt,d)=>{if(ptr)for(const s of D){const x=s[0]-ptr.x,y=s[1]-ptr.y,q=x*x+y*y;if(q<.013){const k=(1-q/.013)*dt*34/(Math.sqrt(q)+.02);s[4]+=x*k;s[5]+=y*k}}
    swarm.step(dt);const m=still.matches?1:1-Math.exp(-dt*5);
    for(let i=0;i<MAXN;i++){const s=D[i],o=i*6,c=i*3;have[c]+=(want[c]-have[c])*m;have[c+1]+=(want[c+1]-have[c+1])*m;have[c+2]+=(want[c+2]-have[c+2])*m;const wob=still.matches?0:Math.sin(T*2+s[8]*7+s[9]*5)*.0016;
      pos4[o]=.06+(s[0]+wob)*.88;pos4[o+1]=.06+(s[1]+wob)*.88;const lum=have[c]*.3+have[c+1]*.59+have[c+2]*.11;pos4[o+2]=Math.max(0,s[2])*(1.14-lum*.12);pos4[o+3]=have[c];pos4[o+4]=have[c+1];pos4[o+5]=have[c+2]}
    gl.viewport(0,0,dotsEl.width,dotsEl.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.uniform1f(gl.getUniformLocation(prog,"s"),w*d*.88/GRID);gl.bufferData(gl.ARRAY_BUFFER,pos4,gl.DYNAMIC_DRAW);gl.drawArrays(gl.POINTS,0,MAXN)},true);poke()});
const local=e=>{const r=dotsEl.getBoundingClientRect();return{x:((e.clientX-r.left)/r.width-.06)/.88,y:((e.clientY-r.top)/r.height-.06)/.88}};
dotsEl.addEventListener("pointermove",e=>ptr=local(e));for(const n of ["pointerleave","pointercancel"])dotsEl.addEventListener(n,()=>ptr=null);
dotsEl.addEventListener("pointerdown",e=>{const q=local(e);for(const s of D){const x=s[0]-q.x,y=s[1]-q.y,r=Math.hypot(x,y)+.03;s[4]+=x/r*(1.6/(r+.12));s[5]+=y/r*(1.6/(r+.12))}});
const TINT=["#FFE3A3","#FFC9B0","#B9EEF5","#C8F2D0","#B5EDE6","#FFDFB8","#CFE5FF","#D3E6FF","#D3F2C4","#FFD3E6","#FFDCC2","#FFE0A0","#E2D0FF","#E6DCF5","#D3FAD6"];
FACES.forEach((f,i)=>{const b=document.createElement("button");b.type="button";b.ariaLabel=cap(f);b.dataset.f=f;b.style.cssText=face(f).replace(/url\([^)]*\)/,"var(--heads)")+`;background-color:${TINT[i]}`;b.setAttribute("aria-pressed",i===0);
  b.onclick=()=>{crew.captain=f;if(gl)seatDots(f);[...$("#faces").children].forEach(q=>q.setAttribute("aria-pressed",q===b));const a=actors.find(a=>a.face===f&&a.role==="roam");if(a){a.drop();actors=actors.filter(q=>q!==a)}poke()};$("#faces").append(b)});

/* Everyone, on the way out. */
/* The parade drifts at one speed and bounces in a wave. */
const stroll=(i,s,gap,span)=>[((T*s*1.5-i*gap)%span+span)%span-s,(T*1.8+i*.13)%1];
let marchers=null;const hey=new Bursts();
scene($("#parade"),(g,w,h,dt)=>{const s=w<700?72:104,gap=s*1.3,span=Math.max(w+s*2,FACES.length*gap);
  halftone(g,0,-6,w,h,28,(x,y)=>y*.045,"#E23F3C");marchers??=FACES.map(()=>springs.add(0,0,0,13));
  FACES.forEach((f,i)=>{const [x,u]=stroll(i,s,gap,span),z=4*s*.34*u*(1-u)+Math.max(0,marchers[i][0]);buddy(g,{face:f,x,y:h-4,s,z,sq:.15*Math.exp(-((Math.min(u,1-u)/.1)**2))-.05*Math.sin(Math.PI*u)**2,lean:.05})});hey.draw(g,dt)});
$("#parade").addEventListener("pointermove",e=>{const r=e.target.getBoundingClientRect(),w=r.width,s=w<700?72:104,gap=s*1.3,span=Math.max(w+s*2,FACES.length*gap),q=e.clientX-r.left;FACES.forEach((_,i)=>{const [x]=stroll(i,s,gap,span);if(Math.abs(x-q)<s*.45&&marchers&&marchers[i][0]<4)marchers[i][4]=900})});
heads.src="@HEADS@";document.documentElement.style.setProperty("--heads",`url(${heads.src})`);drawDesk();
