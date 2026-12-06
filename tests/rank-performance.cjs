// Compare two revisions entirely offline. Requires Playwright + Chromium.
// Usage: node tests/rank-performance.cjs /path/to/before.html [after.html]
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const beforePath = process.argv[2];
if (require.main === module && !beforePath) throw Error('Pass the baseline index.html path');
const afterPath = process.argv[3] || 'index.html';

function instrument(source) {
  const script = [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(x => x[1]).find(x => x.includes('Sound & Screen Archive'));
  const end = script.indexOf("  document.addEventListener('DOMContentLoaded',()=>{");
  assert(end > 0);
  return script.slice(0, end) + `
  const effects=[];
  window.rankTest={state,effects,renderTop100,stepMainRank,moveLiveRankPage,renderLiveRankPage,
    setup(){
      state.isAdmin=true;state.session={user:{id:'offline-owner'}};
      state.rankKind='SONGS';state.rankPeriod='ALL_TIME';state.rankMonth='2026-12';
      state.songs=Array.from({length:5000},(_,i)=>({id:'song-'+i,title:'노래 '+i,artist_name:'가수 '+i%100,
        album_title:'앨범 '+i%300,is_active:i%9!==0,total_plays:5000-i,origin_scope:i%2?'KR':'GLOBAL',
        genre:i%2?'록':'팝',last_played_on:'2026-12-01'}));
      state.favorites.SONGS=state.songs.map(x=>({...x}));
      heartScores=new Map(state.songs.map(x=>[x.id,3]));
      renderCalendar=renderRecentListening=renderArtistHub=renderGlobalSearch=renderAnnual=renderTaste=()=>{};
      $('top100').hidden=false;
      // Side-effect actions are spies; production RPC/auth startup never runs.
      recordSongPlay=async(id)=>effects.push(['play',id]);
      undoRankSongPlay=async(id)=>effects.push(['undo',id]);
      addSongHeart=async(base,b,id)=>effects.push(['heart',base,id]);
      decreaseHeart=async(type,row)=>effects.push(['minus-heart',type,row.id]);
      openRankSongInfo=async(base,kind)=>effects.push(['info',base,kind]);
      openSongEditor=id=>effects.push(['edit',id]);
      changeSongRankExcluded=(id,value)=>effects.push(['exclude',id,value]);
      saveRankDuration=async(video,raw)=>effects.push(['duration',video,raw]);
      window.prompt=()=> '03:20';
      renderTop100();
    },
    search(q){$('rankSearchAll').value=q;redrawMainRank(true);},
    filter(scope,genre){state.rankScope=scope;state.rankGenre=genre;renderTop100();},
    monthly(){state.rankScope='ALL';state.rankGenre='ALL';state.rankPeriod='MONTHLY';state.rankMonth='2026-11';
      state.songMonthlyLoaded=true;state.songFinalized.add('2026-11');
      state.songArchived.set('2026-11',Array.from({length:120},(_,i)=>({song_id:'song-'+i,title:'보관 제목 '+i,artist_name:'과거 가수',genre:'록',origin_scope:'KR',play_count:200-i})));
      renderTop100();},
    live(byArtist=false,metric='count'){
      $('live').hidden=false;$('top100').hidden=true;location.hash='live';
      const events=Array.from({length:5000},(_,i)=>({video_id:'v'+String(i).padStart(10,'0'),artist:'연주자 '+i,title:'공연 '+i}));
      const durations=new Map(events.map((x,i)=>[x.video_id,i%3?180+i%60:undefined]));
      const rows=events.flatMap((x,i)=>Array.from({length:1+i%3},()=>({...x})));
      liveRankCache={ranked:rankByDuration(rows,byArtist,durations,metric),byArtist,metric,owner:state.session.user.id};
      $('liveRankSearch').value='';$('liveRankingPanel').open=true;renderLiveRankPage(true);
    },
    liveSearch(q){$('liveRankSearch').value=q;renderLiveRankPage(true);},
    snapshot(){return JSON.stringify({songs:state.songs,favorites:state.favorites,counts:[...state.songMonthlyCounts],archive:[...state.songArchived]});},
    async csv(){let blob;const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
      URL.createObjectURL=x=>(blob=x,'blob:offline');HTMLAnchorElement.prototype.click=()=>{};
      try{exportRankingCSV();return await blob.text();}finally{URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click;}},
    logout(){state.isAdmin=false;state.session=null;renderTop100();clearLiveRanks();},
  };})();`;
}

async function run(browser, path) {
  const source = fs.readFileSync(path, 'utf8');
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  let requests = 0;
  await context.route('**/*', route => { requests++; return route.abort(); });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent(source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, ''));
  await page.evaluate(() => { location.hash = 'top100'; });
  await page.addScriptTag({ content: instrument(source) });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const result = await page.evaluate(async () => {
    const t = window.rankTest;
    const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rows = root => [...document.querySelectorAll('#' + root + ' > .top100-row')].map(row => ({
      rank: row.querySelector('.top100-rank')?.textContent || row.firstElementChild.textContent,
      title: row.querySelector('.top100-title')?.textContent || row.children[1].textContent,
      count: row.querySelector('.top100-play')?.textContent || row.children[2].textContent,
      links: [...row.querySelectorAll('a')].map(a => [a.href, a.target, a.rel]),
    }));
    const samples = async action => {
      const out = [];
      for (let i = 0; i < 10; i++) {
        const start = performance.now(); action(i);
        const synchronousMs = performance.now() - start;
        await frames(); out.push({ synchronousMs, throughFrameMs: performance.now() - start });
      }
      return out;
    };
    t.setup(); await frames(); const original = t.snapshot();
    // Warm both directions; same fixtures and number of iterations for each revision.
    t.stepMainRank(1); t.stepMainRank(-1); await frames();
    const song = await samples(i => t.stepMainRank(i % 2 === 0 ? 1 : -1));
    const songNodes = document.querySelectorAll('#rankList *').length;
    const cases = { songFirst: rows('rankList') };
    t.stepMainRank(1); cases.songSecond = rows('rankList');
    for (let i = 0; i < 8; i++) t.stepMainRank(1);
    cases.songLast = rows('rankList'); cases.songCSV = await t.csv();
    t.search('#1001'); cases.songExact = rows('rankList');
    t.search('가수 1 노래'); cases.songTerms = rows('rankList');
    t.search('＃１００１'); cases.songUnicode = rows('rankList');
    t.search('존재하지않는검색어'); cases.songEmpty = rows('rankList');
    t.search(''); t.filter('KR', '록'); cases.songFilter = rows('rankList');
    t.filter('ALL', 'ALL'); t.search('#2');
    const openMenu = async () => {
      document.querySelector('#rankList details').open = true;
      await new Promise(r => setTimeout(r, 30));
      return document.querySelector('#rankList details');
    };
    let menu = await openMenu();
    cases.menu = menu.textContent;
    const menuCount = menu.querySelectorAll('button').length;
    menu.open = false; await new Promise(r => setTimeout(r, 20));
    menu = await openMenu(); cases.menuCountAfterReopen = menu.querySelectorAll('button').length;
    if (menuCount !== cases.menuCountAfterReopen) throw Error('Menu duplicated on reopen');
    for (const selector of ['[data-rank-play-only]', '[data-rank-play-minus]', '[data-rank-heart]', '[data-rank-heart-minus]', '[data-rank-lyrics]', '[data-rank-story]', '[data-rank-song]', '[data-rank-remove]']) {
      menu = await openMenu(); const button = menu.querySelector(selector);
      if (!button) throw Error('Missing action ' + selector);
      button.click(); await new Promise(r => setTimeout(r, 30));
    }
    cases.effects = [...t.effects]; cases.songUnchanged = t.snapshot() === original;
    t.monthly(); cases.monthly = rows('rankList'); cases.monthlyCSV = await t.csv();
    const archived = t.snapshot(); t.search('#2'); cases.archiveUnchanged = t.snapshot() === archived;
    // Live video and artist modes keep their original count/duration ordering and links.
    t.live(); await frames();t.moveLiveRankPage(1);t.moveLiveRankPage(-1);await frames();
    const live = await samples(i => t.moveLiveRankPage(i % 2 === 0 ? 1 : -1));
    cases.liveFirst = rows('liveRankRows');t.moveLiveRankPage(1);cases.liveSecond = rows('liveRankRows');
    for(let i=0;i<8;i++)t.moveLiveRankPage(1);cases.liveLast=rows('liveRankRows');
    t.liveSearch('#1001');cases.liveExact=rows('liveRankRows');
    t.liveSearch('연주자 12 공연');cases.liveTerms=rows('liveRankRows');
    t.liveSearch('없음');cases.liveEmpty=rows('liveRankRows');
    t.live(false,'duration');cases.liveDuration=rows('liveRankRows');
    document.querySelector('#liveRankRows button').click();await new Promise(r=>setTimeout(r,20));
    cases.durationEffect=t.effects.at(-1);
    t.live(true);cases.liveArtist=rows('liveRankRows');
    t.live(true,'duration');cases.liveArtistDuration=rows('liveRankRows');
    const saved=t.snapshot();t.logout();cases.logout={songRows:rows('rankList').length,liveRows:rows('liveRankRows').length};
    cases.logoutUnchanged=t.snapshot()===saved;
    return {song,live,songNodes,cases};
  });
  assert.deepEqual(errors, [], 'No browser runtime errors');
  assert.equal(requests, 0, 'No external requests');
  await context.close();
  return result;
}
function stats(samples, field) {
  const a = samples.map(x => x[field]).sort((a,b) => a-b);
  return { median: +(a[4]/2+a[5]/2).toFixed(1), p95: +a[9].toFixed(1) };
}
module.exports={instrument};
if(require.main===module)(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  try {
    const before = await run(browser, beforePath);
    const after = await run(browser, afterPath);
    assert.deepEqual(after.cases, before.cases, 'Every row, link, count, filter, menu action and CSV matches baseline');
    assert.equal(after.cases.songFirst.length,500);assert.equal(after.cases.songLast.length,500);
    assert.equal(after.cases.liveFirst.length,500);assert.equal(after.cases.liveLast.length,500);
    assert.equal(after.cases.monthly.length,100);
    assert.equal(after.cases.songUnchanged,true);assert.equal(after.cases.archiveUnchanged,true);
    const summary = {};
    for (const kind of ['song','live']) {
      summary[kind] = { before:stats(before[kind],'synchronousMs'), after:stats(after[kind],'synchronousMs'),
        beforeFrame:stats(before[kind],'throughFrameMs'),afterFrame:stats(after[kind],'throughFrameMs') };
      assert(summary[kind].after.median < summary[kind].before.median, kind + ' median improved');
      assert(summary[kind].afterFrame.median < summary[kind].beforeFrame.median, kind + ' frame completion improved');
    }
    console.log(JSON.stringify({ fixture:'5000 songs + 5000 favorites; 5000 live videos; Chromium, 1280x900, 4x CPU throttle; 10 transitions each',
      checks:Object.keys(after.cases),assertions:'PASS',summary,songNodes:{before:before.songNodes,after:after.songNodes},
      samples:{before:{song:before.song,live:before.live},after:{song:after.song,live:after.live}} },null,2));
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
