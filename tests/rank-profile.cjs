// Offline browser profile. All network is aborted; production init is never run.
// Requires Playwright and Chromium; uses only synthetic records.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const source=fs.readFileSync(process.env.ARCHIVE_SOURCE||'index.html','utf8');
 const script=[...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x=>x[1]).find(x=>x.includes('Sound & Screen Archive'));
 const cutoff=script.indexOf("  document.addEventListener('DOMContentLoaded',()=>{");
 assert(cutoff>0);
 const injected=script.slice(0,cutoff)+`
 window.rankTest={state, renderTop100, stepMainRank, mainRankBlocks, rankedItems, monthEntries,
 setup(n){state.isAdmin=true;state.rankKind='SONGS';state.rankPeriod='ALL_TIME';state.rankMonth='2026-12';
 state.songs=Array.from({length:n},(_,i)=>({id:'song-'+i,title:'노래 '+i,artist_name:'가수 '+i%100,album_title:'앨범 '+i%300,is_active:true,total_plays:n-i,origin_scope:'KR',genre:'록',last_played_on:'2026-12-01'}));
 state.favorites.SONGS=state.songs.map(x=>({...x}));
 renderCalendar=renderRecentListening=renderArtistHub=renderGlobalSearch=renderAnnual=renderTaste=()=>{};
 $('top100').hidden=false;renderTop100();},
 snapshot(){return JSON.stringify({songs:state.songs,monthly:[...state.songMonthlyCounts],archives:[...state.songArchived]});},
 visible(){return mainRankVisible.map(x=>[x.x.id,x.rank]);},
 search(q){$('rankSearchAll').value=q;redrawMainRank(true);},

 };})();`;
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{
 const context=await browser.newContext({viewport:{width:1280,height:900}});let requests=0;
 await context.route('**/*',r=>{requests++;return r.abort();});
 const page=await context.newPage();await page.setContent(source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link\b[^>]*>/g,''));
 await page.evaluate(()=>{location.hash='top100';});await page.addScriptTag({content:injected});
 const cdp=await context.newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
 const result=await page.evaluate(async()=>{
 const t=window.rankTest;t.setup(5000);const before=t.snapshot(),expected=t.rankedItems().map(x=>x.id),durations=[];
 for(let i=0;i<10;i++){const start=performance.now();t.stepMainRank(i%2===0?1:-1);const synchronousMs=performance.now()-start;
 await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));durations.push({synchronousMs,throughFrameMs:performance.now()-start});}
 const page0=t.visible();t.stepMainRank(1);const page1=t.visible();
 const baselineNodes=document.querySelectorAll('#rankList *').length;
 // Isolate costs without changing application source or persisted data.
 const rows=t.rankedItems();t.mainRankBlocks(rows,'');const start=performance.now();for(let i=0;i<100;i++)t.mainRankBlocks(rows,'');const cachedFilter100Ms=performance.now()-start;
 t.search('#1001');const exact=t.visible();t.search('');
 for(let i=0;i<9;i++)t.stepMainRank(1);const lastPage=t.visible();
 const snapshots=[{song_id:'archived',artist_name:'과거 가수',title:'보관된 노래',play_count:7}];
 t.state.songFinalized.add('2026-11');t.state.songArchived.set('2026-11',snapshots);const saved=JSON.stringify(snapshots);
 const archived=t.monthEntries('2026-11','SONGS');const archiveUnchanged=JSON.stringify(snapshots)===saved;
 t.state.songArchived.delete('2026-11');t.state.songFinalized.delete('2026-11');
 return {durations,cachedFilter100Ms,baselineNodes,page0,page1,lastPage,exact,expected,archived,archiveUnchanged,unchanged:t.snapshot()===before};
 });
 assert.equal(result.unchanged,true);assert.deepEqual(result.page0.map(x=>x[0]),result.expected.slice(0,500));assert.deepEqual(result.page1.map(x=>x[0]),result.expected.slice(500,1000));assert.equal(result.exact.length,1);assert.equal(result.exact[0][1],1001);
 assert.deepEqual(result.lastPage.map(x=>x[0]),result.expected.slice(4500,5000));assert.equal(result.archiveUnchanged,true);assert.equal(result.archived[0]._monthlyCount,7);
 const {page0,page1,lastPage,exact,expected,archived,...metrics}=result;console.log(JSON.stringify({fixture:'5000 songs + 5000 favorites, 4x CPU throttle',...metrics,assertions:'first/second/last page IDs/order, exact search, archived count and records unchanged: PASS',blockedRequests:requests},null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
