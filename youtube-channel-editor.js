/* Administrator-only YouTube channel editor. Only the public OAuth client ID is stored locally per owner; no tokens or secrets are persisted. */
window.initPersonalYouTubeEditor = function(root, adapter) {
  'use strict';
  if (!root || root.dataset.ready) return null;
  root.dataset.ready='1';
  const $=id=>root.querySelector('[data-yte="'+id+'"]');
  const el=(tag,t)=>{const x=document.createElement(tag);if(t!==undefined)x.textContent=t;return x;};
  const button=(t,fn)=>{const b=el('button',t);b.type='button';b.className='button button-outline button-small';b.onclick=fn;return b;};
  let token='',expiry=0,channel=null,videos=[],drafts=new Map(),selected=new Set(),page=0,epoch=0,busy=false,owner=null,backupKey='';
  const pageSize=20, maxBatch=20, scope='https://www.googleapis.com/auth/youtube.force-ssl';
  const status=t=>{$('status').textContent=t;};
  // Local, title-only patch import. No patch is uploaded to the website or YouTube until the existing backup + apply flow.
  const patchBox=el('div');patchBox.className='quick-owned-search';
  const patchLabel=el('label','검수 완료 제목 수정 파일 (JSON)');const patchInput=el('input');patchInput.type='file';patchInput.accept='.json,application/json';patchLabel.append(patchInput);
  const patchToggle=el('input');patchToggle.type='checkbox';const patchFilter=el('label',' 수정 후보만 보기');patchFilter.prepend(patchToggle);
  const patchHint=el('p','채널과 원본 제목·설명·공개상태가 일치하는 영상만 선택합니다. 파일을 불러와도 실제 수정하지 않습니다. 한 번에 최대 20개.');
  patchBox.append(patchLabel,patchFilter,patchHint);$('rows').before(patchBox);
  function inspectTitlePatch(p,c,loaded){
    if(!p||p.format!=='personal-youtube-title-patch-v1'||p.channel_id!==c.id)throw Error('수정 파일과 연결된 채널이 다릅니다.');
    if(!Array.isArray(p.videos)||!Number.isInteger(p.count)||p.count!==p.videos.length||p.count<1||p.count>maxBatch)throw Error('한 파일에 1~'+maxBatch+'개만 허용됩니다.');
    const byId=new Map(loaded.map(v=>[v.id,v])),seen=new Set(),eligible=[],skipped=[];
    for(const x of p.videos){
      if(!x||typeof x.video_id!=='string'||!/^[A-Za-z0-9_-]{11}$/.test(x.video_id)||seen.has(x.video_id))throw Error('잘못된 영상 ID 또는 중복 ID');
      seen.add(x.video_id);
      if(typeof x.original_title!=='string'||typeof x.original_description!=='string'||typeof x.proposed_title!=='string'||x.proposed_description!==x.original_description||!['public','private','unlisted'].includes(x.privacy_status)||!x.proposed_title.trim()||Array.from(x.proposed_title).length>100||/[<>]/.test(x.proposed_title+x.original_description)||new TextEncoder().encode(x.original_description).length>5000)throw Error('제목 전용 수정 규칙 위반: '+x.video_id);
      const v=byId.get(x.video_id);
      if(!v||v.snippet.channelId!==c.id||v.status?.privacyStatus!==x.privacy_status||(v.snippet.description||'')!==x.original_description){skipped.push(x.video_id+' 원본 정보 불일치');continue;}
      if(v.snippet.title===x.proposed_title){skipped.push(x.video_id+' 이미 반영 또는 변경 없음');continue;}
      if(v.snippet.title!==x.original_title){skipped.push(x.video_id+' 기존 제목 변경됨');continue;}
      eligible.push({v,title:x.proposed_title,description:x.original_description});
    }
    return {eligible,skipped};
  }
  function resetPatch(){patchInput.value='';patchToggle.checked=false;}
  patchToggle.onchange=()=>{page=0;render();};
  patchInput.onchange=async()=>{
    const f=patchInput.files?.[0];if(!f)return;
    try{
      if(!ready()||busy||!channel||!videos.length)throw Error('먼저 본인 유튜브 채널의 전체 영상을 불러오세요.');
      if(f.size>1000000)throw Error('수정 파일은 1MB 이하만 허용됩니다.');
      const e=epoch,c=channel;const p=JSON.parse(await f.text());requireActive(e);if(busy||channel!==c)throw Error('채널 상태가 바뀌었습니다. 다시 시도하세요.');
      const {eligible,skipped}=inspectTitlePatch(p,c,videos);
      if(!eligible.length){status('적용 가능 후보 없음 · '+skipped.join(' · '));return;}
      if(drafts.size&&videos.some(v=>drafts.has(v.id)&&changed(v))&&!confirm('기존 미적용 초안을 지우고 이 수정 파일로 바꿀까요?'))return;
      drafts.clear();selected.clear();backupKey='';for(const x of eligible){drafts.set(x.v.id,{title:x.title,description:x.description});selected.add(x.v.id);}
      $('search').value='';patchToggle.checked=true;page=0;render();
      status('제목 수정 후보 '+eligible.length+'개 · 보류 '+skipped.length+'개 · 원본 백업 후 실제 적용 버튼을 누르세요. '+skipped.join(' · '));
    }catch(err){status('수정 파일 불러오기 실패: '+err.message);}finally{patchInput.value='';}
  };
  const validClient=v=>/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(v);
  const clientKey=()=>{const id=adapter.owner();return id?'collection.yte.client.v1.'+id:null;};
  function savedClient(){try{const k=clientKey(),v=k?localStorage.getItem(k)||'':'';return validClient(v)?v:'';}catch(e){return '';}}
  function rememberClient(v){try{const k=clientKey();if(!k||!validClient(v))return false;localStorage.setItem(k,v);return localStorage.getItem(k)===v;}catch(e){return false;}}
  function restoreClient(){if(adapter.owner()&&!$('client').value.trim())$('client').value=savedClient();}
  function clientHint(){return savedClient()?'저장된 OAuth 클라이언트 ID 사용 · 구글 계정 연결을 누르세요.':'OAuth 클라이언트 ID를 처음 한 번 입력하세요. 이 브라우저에 저장됩니다.';}
  $('client').addEventListener('change',()=>{const v=$('client').value.trim();if(validClient(v)&&adapter.owner())status(rememberClient(v)?'OAuth 클라이언트 ID 저장 완료 · 구글 계정 연결을 누르세요.':'이 브라우저에 ID 저장 불가 · 연결은 가능합니다.');});
  const active=(e=epoch)=>adapter.owner() && adapter.owner()===owner && e===epoch;
  const ready=()=>active()&&token&&Date.now()<expiry;
  const requireActive=e=>{if(!ready()||!active(e))throw Error('연결이 종료되었습니다. 다시 연결하세요.');};
  function clear(revoke=false){
    const old=token;epoch++;token='';expiry=0;channel=null;videos=[];drafts.clear();selected.clear();page=0;busy=false;owner=null;backupKey='';
    resetPatch();$('client').value='';$('search').value='';$('channel').textContent='';$('rows').replaceChildren();$('page').textContent='';status('연결되지 않음');sync();root.open=false;
    if(revoke&&old&&window.google?.accounts?.oauth2)window.google.accounts.oauth2.revoke(old,()=>{});
  }
  function sync(){
    patchInput.disabled=busy||!ready()||!channel||!videos.length;patchToggle.disabled=busy||!ready()||!videos.length;
    $('connect').disabled=busy;$('load').disabled=busy||!ready();$('disconnect').disabled=!token&&!busy;
    for(const id of ['generate','select','selectall','unselect','backup','apply','import'])$(id).disabled=busy||!ready()||!channel||!videos.length;
    if($('exportall'))$('exportall').disabled=busy||!ready()||!channel||!videos.length;
    $('prev').disabled=busy||page<=0;$('next').disabled=busy||((page+1)*pageSize>=filtered().length);
  }
  async function api(path,params,e,body){
    requireActive(e);const url='https://www.googleapis.com/youtube/v3/'+path+'?'+new URLSearchParams(params);
    const response=await fetch(url,{method:body?'PUT':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    requireActive(e);const data=await response.json();
    if(!response.ok){if(response.status===401){token='';expiry=0;}throw Error(data.error?.message||'YouTube API 오류 '+response.status);}
    return data;
  }
  function loadGIS(){
    if(window.google?.accounts?.oauth2)return Promise.resolve();
    return new Promise((resolve,reject)=>{const s=el('script');s.src='https://accounts.google.com/gsi/client';s.async=true;s.onload=resolve;s.onerror=()=>{s.remove();reject(Error('Google 로그인 로드 실패. Brave 차단 설정을 확인하세요.'));};document.head.append(s);});
  }
  // Load GIS before the connect click so the popup is initiated directly by the user gesture.
  root.addEventListener('toggle',()=>{if(root.open&&adapter.owner()){restoreClient();loadGIS().then(()=>{if(adapter.owner()&&root.open&&!busy)status(token?'연결됨':clientHint());}).catch(e=>status(e.message));}});
  $('connect').onclick=()=>{
    if(!adapter.owner()||busy)return;const client=$('client').value.trim();
    if(!validClient(client)){status('Google Cloud 웹 OAuth 클라이언트 ID를 입력하세요.');return;}
    rememberClient(client);
    if(!window.google?.accounts?.oauth2){status('Google 로그인 준비 중입니다. 준비 후 연결 버튼을 다시 누르세요.');loadGIS().then(()=>status('준비 완료. 연결 버튼을 다시 누르세요.')).catch(e=>status(e.message));return;}
    resetPatch();const e=++epoch;owner=adapter.owner();token='';expiry=0;channel=null;videos=[];drafts.clear();selected.clear();backupKey='';page=0;busy=true;render();status('Google 계정에서 본인 채널과 권한을 선택하세요.');
    const fail=err=>{if(active(e)){busy=false;status(err?.error_description||err?.message||err?.type||err?.error||'권한 승인 실패');sync();}};
    try{window.google.accounts.oauth2.initTokenClient({client_id:client,scope,include_granted_scopes:false,callback:r=>{
      if(!active(e))return;if(r.error||!r.access_token||!String(r.scope||'').split(' ').includes(scope)){fail(r);return;}
      token=r.access_token;expiry=Date.now()+Math.max(0,Number(r.expires_in||3600)-30)*1000;busy=false;status('연결 완료. 채널 영상 전체 불러오기를 누르세요.');sync();
    },error_callback:fail}).requestAccessToken({prompt:'select_account consent'});}catch(err){fail(err);}
  };
  $('disconnect').onclick=()=>clear(true);
  async function load(){
    if(!ready()||busy)return;resetPatch();const e=epoch;busy=true;videos=[];drafts.clear();selected.clear();backupKey='';page=0;render();status('채널 조회 중…');
    try{
      const c=await api('channels',{part:'snippet,contentDetails',mine:'true',maxResults:'50'},e);
      if(c.items?.length!==1)throw Error('채널을 하나만 선택하여 다시 연결하세요.');
      channel=c.items[0];$('channel').textContent=channel.snippet.title+' ('+channel.id+')';
      const playlist=channel.contentDetails?.relatedPlaylists?.uploads;if(!playlist)throw Error('업로드 목록 없음');
      let next='',ids=new Set();
      do{const p=await api('playlistItems',{part:'contentDetails',playlistId:playlist,maxResults:'50',...(next?{pageToken:next}:{})},e);
        for(const i of p.items||[])if(i.contentDetails?.videoId)ids.add(i.contentDetails.videoId);next=p.nextPageToken||'';status('영상 ID '+ids.size+'개 확인 중…');
      }while(next);
      const all=[...ids],found=[];
      for(let i=0;i<all.length;i+=50){const p=await api('videos',{part:'snippet,status,contentDetails',id:all.slice(i,i+50).join(','),maxResults:'50'},e);
        for(const v of p.items||[])if(v.snippet?.channelId===channel.id)found.push(v);status('영상 정보 '+found.length+' / '+all.length+' 조회 중…');}
      requireActive(e);videos=found;status('본인 채널 '+videos.length+'개 조회 완료 · 조회 불가 '+(ids.size-videos.length)+'개 · 실제 수정 없음');
    }catch(err){if(active(e))status('조회 실패: '+err.message);}finally{if(active(e)){busy=false;render();}}
  }
  $('load').onclick=load;
  const clean=s=>String(s||'').trim();
  function proposed(v,m){
    const original=v.snippet;
    if(!m)return {title:original.title,description:original.description||''};
    const tracks=clean(m.tracks).split(/\r?\n/).map(clean).filter(Boolean);
    const artist=clean(m.artist),event=clean(m.event_name),date=clean(m.event_date),venue=clean(m.venue);
    // Only use stored metadata, never treat an upload date or a guessed track as a performance fact.
    const title=artist&&tracks.length?[artist+' - '+(tracks.length===1?tracks[0]:'공연 영상'),event,date].filter(Boolean).join(' | '):original.title;
    const lines=[artist&&'가수·연주자: '+artist,event&&'공연: '+event,date&&'공연일: '+date,venue&&'장소: '+venue,tracks.length&&'수록곡:\n'+tracks.join('\n')].filter(Boolean);
    const block=lines.length?'[공연 정보]\n'+lines.join('\n')+'\n[/공연 정보]':'';
    const old=String(original.description||'').replace(/\n?\n?\[공연 정보\][\s\S]*?\[\/공연 정보\]/g,'').trimEnd();
    return {title:Array.from(title).length<=100?title:original.title,description:block?[old,block].filter(Boolean).join('\n\n'):original.description||''};
  }
  function filtered(){const q=clean($('search').value).toLowerCase();return videos.filter(v=>(!patchToggle.checked||selected.has(v.id))&&(!q||[v.id,v.snippet.title,v.snippet.description,adapter.metadata(v.id)?.artist,adapter.metadata(v.id)?.event_name,adapter.metadata(v.id)?.tracks].join(' ').toLowerCase().includes(q)));}
  function draft(v){if(!drafts.has(v.id))drafts.set(v.id,{title:v.snippet.title,description:v.snippet.description||''});return drafts.get(v.id);}
  function changed(v){const d=draft(v);return d.title!==v.snippet.title||d.description!==(v.snippet.description||'');}
  function render(){
    const r=$('rows');r.replaceChildren();const list=filtered();page=Math.min(page,Math.max(0,Math.ceil(list.length/pageSize)-1));
    $('page').textContent=list.length?((page+1)+' / '+Math.ceil(list.length/pageSize)+' · 선택 '+selected.size+'개'):'';
    for(const v of list.slice(page*pageSize,(page+1)*pageSize)){
      const row=el('article');row.className='pv-row';const check=el('input');check.type='checkbox';check.checked=selected.has(v.id);check.disabled=busy;check.onchange=()=>{check.checked?selected.add(v.id):selected.delete(v.id);backupKey='';$('page').textContent='선택 '+selected.size+'개 · '+(page+1)+' / '+Math.ceil(list.length/pageSize);};
      const label=el('label');label.append(check,document.createTextNode(' '+v.snippet.title+' · '+(v.status?.privacyStatus||'상태 미확인')));row.append(label);
      const m=adapter.metadata(v.id);row.append(el('p',m?'취향수집록 공연 정보 연결됨':'공연 정보 미등록 — 곡명·공연일 추정하지 않음'));
      const old=el('details');old.append(el('summary','기존 제목·설명'),el('p',v.snippet.title));const p=el('p',v.snippet.description||'(설명 없음)');p.style.whiteSpace='pre-wrap';old.append(p);row.append(old);
      const d=draft(v);for(const [k,t] of [['title','변경할 제목'],['description','변경할 설명']]){const l=el('label',t);const input=el(k==='title'?'input':'textarea');if(k==='description')input.rows=5;input.style.width='100%';input.value=d[k];input.disabled=busy;input.oninput=()=>{d[k]=input.value;backupKey='';};l.append(input);row.append(l);}
      row.append(button('공연 정보로 초안 생성',()=>{if(busy)return;drafts.set(v.id,proposed(v,adapter.metadata(v.id)));backupKey='';render();}));
      row.append(button('취향수집록 공연 정보 수정',()=>{if(!busy&&active())adapter.edit(v,channel);}));
      const a=el('a','YouTube Studio에서 열기');a.href='https://studio.youtube.com/video/'+v.id+'/edit';a.target='_blank';a.rel='noopener noreferrer';a.className='button button-outline button-small';row.append(a);r.append(row);
    }sync();
  }
  $('search').oninput=()=>{page=0;render();};$('prev').onclick=()=>{page--;render();};$('next').onclick=()=>{page++;render();};
  $('select').onclick=()=>{for(const v of filtered().slice(page*pageSize,(page+1)*pageSize))selected.add(v.id);backupKey='';render();};
  $('selectall').onclick=()=>{for(const v of filtered())selected.add(v.id);backupKey='';render();};
  $('unselect').onclick=()=>{selected.clear();backupKey='';render();};
  $('generate').onclick=()=>{let n=0;for(const v of videos)if(selected.has(v.id)&&adapter.metadata(v.id)){drafts.set(v.id,proposed(v,adapter.metadata(v.id)));n++;}backupKey='';render();status(n+'개 초안 생성. 미등록 곡은 자동 추정하지 않습니다.');};
  function batch(){return videos.filter(v=>selected.has(v.id)&&changed(v));}
  function key(items){return JSON.stringify(items.map(v=>[v.id,v.etag,draft(v)]));}
  function validate(items){if(!items.length)throw Error('선택한 영상 중 변경된 항목이 없습니다.');if(items.length>maxBatch)throw Error('한 번에 최대 '+maxBatch+'개씩 선택하세요.');for(const v of items){const d=draft(v);if(!d.title.trim()||Array.from(d.title).length>100||new TextEncoder().encode(d.description).length>5000||/[<>]/.test(d.title+d.description))throw Error('제목 1~100자, 설명 5000바이트 이하, 꺾쇠 제외: '+v.id);}}
  if($('exportall'))$('exportall').onclick=()=>{
    if(!ready()||busy||!channel||!videos.length)return;
    // This is a local download, not a write to the archive or YouTube.
    const data={format:'personal-youtube-source-v1',channel_id:channel.id,channel_title:channel.snippet.title,exported_at:new Date().toISOString(),count:videos.length,videos:videos.map(v=>({video_id:v.id,original_title:v.snippet.title,original_description:v.snippet.description||'',published_at:v.snippet.publishedAt||null,tags:v.snippet.tags||[],duration:v.contentDetails?.duration||null,privacy_status:v.status?.privacyStatus||null,archive_metadata:adapter.metadata(v.id)||null}))};
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json;charset=utf-8'}));const a=el('a');a.href=url;a.download='youtube-channel-all-'+channel.id+'-'+new Date().toISOString().slice(0,10)+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    status(videos.length+'개 전체 원본 정보 다운로드 요청 완료 · 개인정보가 포함될 수 있으므로 비공개로 보관하세요. 실제 수정 없음');
  };
  $('backup').onclick=()=>{try{if(!ready()||busy)return;const items=batch();validate(items);const data={channel:channel.id,created:new Date().toISOString(),videos:items.map(v=>({id:v.id,etag:v.etag,snippet:v.snippet,privacyStatus:v.status?.privacyStatus,proposed:draft(v)}))};const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download='youtube-metadata-backup-'+Date.now()+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);backupKey=key(items);status('원본 백업 다운로드 요청 완료. 파일을 확인한 후 적용하세요.');}catch(err){status(err.message);}};
  $('apply').onclick=async()=>{if(!ready()||busy)return;let items;try{items=batch();validate(items);if(backupKey!==key(items))throw Error('현재 선택 및 변경 내용의 원본 백업을 먼저 다운로드하세요.');}catch(err){status(err.message);return;}
    if(!confirm(channel.snippet.title+' 채널의 영상 '+items.length+'개 제목·설명만 실제 수정할까요? 백업 파일을 확인하세요.'))return;
    const e=epoch;busy=true;render();let done=0;const results=[];
    try{for(const v of items){requireActive(e);const fresh=(await api('videos',{part:'snippet,status',id:v.id},e)).items?.[0];if(!fresh||fresh.snippet.channelId!==channel.id||fresh.etag!==v.etag){results.push(v.id+' 외부 변경 감지: 보류');continue;}
      const s=fresh.snippet,d=draft(v),snippet={title:d.title.trim(),description:d.description,categoryId:s.categoryId};
      for(const k of ['tags','defaultLanguage','defaultAudioLanguage'])if(s[k]!==undefined)snippet[k]=s[k];
      const updated=await api('videos',{part:'snippet',},e,{id:v.id,snippet});requireActive(e);
      Object.assign(v,updated,{status:fresh.status});drafts.delete(v.id);selected.delete(v.id);done++;results.push(v.id+' 성공');status(done+'개 수정 완료');
    }}catch(err){results.push('중단: '+err.message);}finally{if(active(e)){busy=false;backupKey='';render();status('성공 '+done+' / '+items.length+'개. '+results.join(' · '));}}
  };
  $('import').onclick=async()=>{if(!ready()||busy||!selected.size)return;const list=videos.filter(v=>selected.has(v.id));if(!confirm('선택한 '+list.length+'개를 개인 영상 목록에 등록할까요? 기존 기록은 덮어쓰지 않고 시청 횟수도 추가하지 않습니다.'))return;const e=epoch;busy=true;render();try{const result=await adapter.import(list,channel,()=>active(e));if(active(e))status(result);}catch(err){if(active(e))status('등록 실패 또는 중단: '+err.message);}finally{if(active(e)){busy=false;render();}}};
  restoreClient();sync();return {clear,refresh:()=>{if(root.open)restoreClient();if(active())render();}};
};
