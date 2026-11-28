import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const browser=await chromium.launch({args:['--no-sandbox']});
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const results=[];
for(let run=0;run<5;run++){
  for(const [side,port] of [['baseline',5175],['candidate',5174]]){
    const context=await browser.newContext();const page=await context.newPage();let frames=0;const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    page.on('websocket',ws=>{if(ws.url().includes('/api/sessions/'))ws.on('framereceived',()=>frames++);});
    await page.goto(`http://localhost:${port}/s/${a}`);
    await page.locator('.thread-inner:not(.quiet)').waitFor();
    await page.locator(`a[href="/s/${b}"]`).first().waitFor();
    for(let index=0;index<7;index++){
      const id=index%2===0?b:a, before=frames;
      const sample=await page.evaluate(async id=>{
        const previous=document.querySelector("main.chat");const start=performance.now();document.querySelector(`a[href="/s/${id}"]`).click();
        let sawLoading=false;
        return await new Promise(resolve=>{
          const paint=()=>{
            sawLoading ||= !!document.querySelector('.thread-inner.quiet');
            if(location.pathname==='/s/'+id && document.querySelector('main.chat')!==previous && document.querySelector('.thread-inner:not(.quiet)')){
              requestAnimationFrame(()=>resolve({ms:performance.now()-start,sawLoading}));
            }else requestAnimationFrame(paint);
          };requestAnimationFrame(paint);
        });
      },id);
      assert.equal(await page.locator('.thread-inner:not(.quiet)').count(),1);
      results.push({run,side,kind:index===0?'cold':'warm',...sample,framesDuring:frames-before});
    }
    assert.deepEqual(errors,[]);await context.close();
  }
}
await browser.close();
await writeFile('work/release-compare.json',JSON.stringify({baseline:'56f18f4',candidate:'dce83e3',fixture:'Two real containerless clone-failed local sessions; production bundles; no model transcript',results},null,2));
for(const side of ['baseline','candidate'])for(const kind of ['cold','warm']){const rows=results.filter(r=>r.side===side&&r.kind===kind),xs=rows.map(r=>r.ms).sort((a,b)=>a-b);console.log({side,kind,n:xs.length,median:xs[Math.floor(xs.length/2)],min:xs[0],max:xs.at(-1),loading:rows.filter(r=>r.sawLoading).length,framesDuring:rows.reduce((n,r)=>n+r.framesDuring,0)});}
