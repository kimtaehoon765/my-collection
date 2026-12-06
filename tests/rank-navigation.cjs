// Offline keyboard/mobile/print checks for offscreen ranked rows.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {instrument}=require('./rank-performance.cjs');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{
  const source=fs.readFileSync('index.html','utf8');
  for(const mobile of [false,true]){
   const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1280,height:900},...(mobile?{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1'}:{})});
   let requests=0;const errors=[];await context.route('**/*',r=>{requests++;return r.abort();});
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.setContent(source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link\b[^>]*>/g,''));
   await page.evaluate(()=>location.hash='top100');await page.addScriptTag({content:instrument(source)});await page.evaluate(()=>rankTest.setup());
   assert.equal(await page.locator('#rankList > .top100-row').count(),500);
   const last=page.locator('#rankList > .top100-row').last();
   await last.locator('summary').focus();await page.keyboard.press('Enter');
   await last.locator('[data-rank-play-only]').waitFor({state:'visible'});
   const box=await last.boundingBox();assert(box.height>0);
   assert(await last.locator('[data-rank-play-only]').isEnabled());
   assert.match(await last.locator('a').first().getAttribute('href'),mobile?/^https:\/\/m.youtube.com\//:/^https:\/\/www.youtube.com\//);
   await last.locator('[data-rank-play-only]').click();
   await page.waitForFunction(()=>rankTest.effects.some(x=>x[0]==='play'&&x[1]==='song-499'));
   // Fast page/search changes must not retain menus from the previous page.
   await page.evaluate(()=>{rankTest.stepMainRank(1);rankTest.stepMainRank(-1);rankTest.search('#1001');});
   assert.equal(await page.locator('#rankList > .top100-row').count(),1);
   assert.equal(await page.locator('#rankList .top100-rank').textContent(),'1001');
   await page.emulateMedia({media:'print'});
   assert.equal(await page.locator('#rankList > .top100-row').evaluate(el=>getComputedStyle(el).contentVisibility),'visible');
   await page.emulateMedia({media:'screen'});
   await page.evaluate(()=>rankTest.live());
   const liveLast=page.locator('#liveRankRows > .top100-row').last();
   await liveLast.locator('a').first().focus();
   assert.equal(await liveLast.locator('a').first().evaluate(el=>el===document.activeElement),true);
   assert.match(await liveLast.locator('a').first().getAttribute('href'),/^https:\/\/www.youtube.com\/watch\?v=/);
   await liveLast.locator('button').click();
   await page.waitForFunction(()=>rankTest.effects.some(x=>x[0]==='duration'));
   // Native content-visibility fallback retains the full list in older browsers.
   await page.addStyleTag({content:'#rankList>.top100-row,#liveRankRows>.top100-row{content-visibility:visible;contain-intrinsic-size:none}'});
   assert.equal(await page.locator('#liveRankRows > .top100-row').count(),500);
   await page.evaluate(()=>rankTest.logout());
   assert.equal(await page.locator('#rankList > .top100-row').count(),0);
   assert.equal(await page.locator('#liveRankRows > .top100-row').count(),0);
   assert.deepEqual(errors,[]);assert.equal(requests,0);
   console.log((mobile?'Mobile 390px':'Desktop 1280px')+': keyboard, offscreen actions, YouTube links, rapid navigation, print, fallback, logout PASS');
   await context.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
