import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({args:['--no-sandbox']});
const page = await browser.newPage();
const a='11111111-1111-4111-8111-111111111111', b='22222222-2222-4222-8222-222222222222';
const errors=[];page.on('pageerror',e=>errors.push(String(e)));
const sockets=new Set();page.on('websocket',ws=>{if(ws.url().includes('/api/sessions/')){sockets.add(ws);ws.on('close',()=>sockets.delete(ws));}});
await page.goto((process.env.BASE ?? 'http://localhost:5173')+'/s/'+a);
await page.locator('.thread-inner:not(.quiet)').waitFor();
await page.locator(`a[href="/s/${b}"]`).first().waitFor();
await page.locator('textarea').fill('A retained draft');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1kAAAAASUVORK5CYII=', 'base64');
let releaseUpload; const uploadGate=new Promise(r=>releaseUpload=r);
let uploadStarted; const uploading=new Promise(r=>uploadStarted=r);
await page.route('**/api/sessions/'+a+'/files',async route=>{uploadStarted();await uploadGate;await route.continue();});
console.log('routes',await page.locator('input[type=file]').count());
await page.locator('input[type=file]').setInputFiles({name:'held.png',mimeType:'image/png',buffer:png});
// Wait on the actual upload request rather than a timer.
await uploading;
await page.locator(`a[href="/s/${b}"]`).first().click();
await page.locator('.thread-inner:not(.quiet)').waitFor();
assert.equal(await page.locator('textarea').inputValue(),'');
await page.locator('textarea').fill('B retained draft');
releaseUpload();
await page.locator(`a[href="/s/${a}"]`).first().click();
await page.locator('.prompt-images figure[data-state=ready]').waitFor();
assert.equal(await page.locator('textarea').inputValue(),'A retained draft');
const timings=[];
await page.context().setOffline(true);
for(let i=0;i<5;i++){
  for(const [id,text] of [[b,'B retained draft'],[a,'A retained draft']]){
    const elapsed=await page.evaluate(async ({id,text})=>{
      const start=performance.now();
      document.querySelector(`a[href="/s/${id}"]`).click();
      return await new Promise(resolve=>{
        const committed=()=>{
          if(document.querySelector('textarea')?.value===text && !document.querySelector('.thread-inner.quiet')) {
            requestAnimationFrame(()=>resolve(performance.now()-start));
          } else requestAnimationFrame(committed);
        };
        requestAnimationFrame(committed);
      });
    },{id,text});
    timings.push(elapsed);
  }
}
await page.context().setOffline(false);
let releaseSend;const sendGate=new Promise(r=>releaseSend=r);
let sendStarted;const sending=new Promise(r=>sendStarted=r);
await page.route('**/api/sessions/'+a+'/messages',async route=>{const response=await route.fetch();assert.equal(response.status(),409);sendStarted();await sendGate;await route.fulfill({response});});
await page.getByRole('button',{name:'Send',exact:true}).click();
await sending;
await page.locator('textarea').fill('newer A');
await page.locator(`a[href="/s/${b}"]`).first().click();
releaseSend();
assert.equal(await page.locator('textarea').inputValue(),'B retained draft');
await page.locator(`a[href="/s/${a}"]`).first().click();
await page.waitForFunction(()=>document.querySelector('textarea')?.value==='A retained draft\n\nnewer A');
assert.equal(await page.locator('.prompt-images figure').count(),1);
assert.deepEqual(errors,[]);
assert.equal(sockets.size,1);
console.log(JSON.stringify({passed:true,warmOfflineSwitchMs:timings,sessionSockets:sockets.size,pageErrors:errors}));
await page.screenshot({path:'work/warm-browser.png'});
await browser.close();
