create table public.takeout_play_imports (
 video_id text not null check(video_id ~ '^[A-Za-z0-9_-]{11}$'),
 watched_at timestamptz not null,
 account_label text not null check(length(account_label) between 1 and 80),
 kind text not null check(kind in ('song','album','classical')),
 target_id uuid not null,
 imported_at timestamptz not null default now(),
 primary key(video_id,watched_at)
);
alter table public.takeout_play_imports enable row level security;
revoke all on public.takeout_play_imports from public,anon,authenticated;
grant select on public.takeout_play_imports to authenticated;
create policy takeout_import_admin_read on public.takeout_play_imports for select to authenticated using ((select public.is_collection_admin()));
create index takeout_import_target_time_idx on public.takeout_play_imports(kind,target_id,watched_at);
create or replace function collection_recovery.takeout_import(p_rows jsonb,p_account text,p_apply boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare j jsonb; result jsonb:='[]'::jsonb; status text; video text; ts timestamptz; d date; mo date; k text; tid uuid; artist text; title text; n int; prev int; imported int; dated int; rec public.classical_records%rowtype; reason text; did_apply boolean; proposed boolean; archive_exists boolean;
begin
if auth.uid() is null or not public.is_collection_admin() then raise exception 'Administrator required' using errcode='42501';end if;
if p_account is null or length(btrim(p_account)) not between 1 and 80 or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>200 then raise exception 'Invalid batch';end if;
for j in select value from jsonb_array_elements(p_rows) loop
 begin
 video:=j->>'video';ts:=(j->>'time')::timestamptz;k:=j->>'kind';tid:=nullif(j->>'target','')::uuid;artist:=btrim(coalesce(j->>'artist',''));title:=btrim(coalesce(j->>'title',''));d:=(ts at time zone 'Asia/Seoul')::date;mo:=date_trunc('month',d::timestamp)::date;status:='ready';reason:='';proposed:=false;archive_exists:=false;
 if video is null or video !~ '^[A-Za-z0-9_-]{11}$' or ts is null or ts>now()+interval '5 minutes' or k is null or k not in ('song','album','classical') then raise exception 'Invalid event';end if;
 -- The earlier import did not have a complete video/time ledger. Never automatically replay that period.
 if d<=date '2026-11-29' then status:='legacy';reason:='기존 일괄 반영 기간 · 별도 대조 필요';
 else
 if p_apply then perform pg_advisory_xact_lock(hashtext('takeout-event:'||video||'|'||ts::text));end if;
 if exists(select 1 from public.takeout_play_imports x where x.video_id=video and x.watched_at=ts) then status:='duplicate';reason:='영상 ID·시각 동일';
 elsif exists(select 1 from public.classical_records r join public.classical_events e on e.record_id=r.id where r.edition='YouTube: '||video and e.kind='PLAY' and e.delta=1 and e.recorded_at=ts) then status:='duplicate';reason:='기존 클래식 영상·시각 동일';
 else
 if tid is null then
  if length(artist) not between 1 and 200 or length(title) not between 1 and 250 then status:='review';reason:='가수/작곡가·제목 확인 필요';
  elsif k='song' then select count(*),(array_agg(id order by id))[1] into n,tid from public.song_listening_records s where lower(btrim(s.artist_name))=lower(artist) and lower(btrim(s.title))=lower(title);
   if n>1 then status:='review';reason:='동일 곡 여러 개 · 기존 항목 지정 필요';elsif n=0 then proposed:=true;end if;
  elsif k='album' then select count(*),(array_agg(id order by id))[1] into n,tid from public.album_records a where a.format in ('CD','LP','CASSETTE','DIGITAL') and lower(btrim(a.artist))=lower(artist) and lower(btrim(a.title))=lower(title);
   if n>1 then status:='review';reason:='여러 판본 · 기존 항목 지정 필요';elsif n=0 then proposed:=true;end if;
  else select count(*),(array_agg(id order by id))[1] into n,tid from public.classical_records r where r.edition='YouTube: '||video;
   if n>1 then status:='review';reason:='여러 연주 · 기존 항목 지정 필요';elsif n=0 then proposed:=true;end if;
  end if;
 end if;
 if status='ready' and not proposed then
  if p_apply then perform pg_advisory_xact_lock(hashtext('takeout-target:'||k||'|'||tid::text));end if;
  if k='song' then
   if not exists(select 1 from public.song_listening_records where id=tid and is_active and rank_excluded_from is null) then status:='review';reason:='활성 일반 음악 대상 확인 필요';
   else perform 1 from public.song_listening_records where id=tid for update;
    select coalesce((select play_count from public.monthly_song_play_counts where song_id=tid and month=mo),0) into prev;
   end if;
  elsif k='album' then
   if not exists(select 1 from public.album_records where id=tid and format in ('CD','LP','CASSETTE','DIGITAL')) then status:='review';reason:='음악 음반 대상 확인 필요';
   else perform 1 from public.album_records where id=tid for update;select coalesce((select play_count from public.monthly_play_counts where album_id=tid and month=mo),0) into prev;end if;
  else
   select * into rec from public.classical_records where id=tid;
   if not found then status:='review';reason:='클래식 연주 대상 확인 필요';
   elsif exists(select 1 from public.classical_events e where e.record_id=tid and e.kind='PLAY' and e.delta=1 and e.recorded_at=ts) then status:='duplicate';reason:='기존 연주·시각 동일';
   else select greatest(0,coalesce(sum(delta),0)) into prev from public.classical_events e where e.record_id=tid and e.kind='PLAY' and e.recorded_at>=mo::timestamp at time zone 'Asia/Seoul' and e.recorded_at<(mo+interval '1 month') at time zone 'Asia/Seoul';end if;
  end if;
  if status='ready' then
   select count(*) into imported from public.takeout_play_imports x where x.kind=k and x.target_id=tid and x.watched_at>=mo::timestamp at time zone 'Asia/Seoul' and x.watched_at<(mo+interval '1 month') at time zone 'Asia/Seoul';
   if k in ('song','album') and exists(select 1 from collection_recovery.play_receipts r where r.kind=k and r.target_id=tid and r.undone_at is null and r.after_count=r.before_count+1 and abs(extract(epoch from (r.created_at-ts)))<=1800) then status:='possible';reason:='수동/자동 감상 시각 30분 이내';
   elsif k='classical' and exists(select 1 from public.classical_events e where e.record_id=tid and e.kind='PLAY' and e.delta=1 and abs(extract(epoch from (e.recorded_at-ts)))<=1800 and not exists(select 1 from public.takeout_play_imports x where x.kind=k and x.target_id=tid and x.watched_at=e.recorded_at)) then status:='possible';reason:='기존 클래식 감상 시각 30분 이내';
   elsif prev>imported then status:='possible';reason:='같은 달 기존 감상 기록 있음 · 중복 확인 필요';
   end if;
  end if;
 end if;
 if k='song' then archive_exists:=exists(select 1 from public.monthly_song_top100_status where month=mo);elsif k='album' then archive_exists:=exists(select 1 from public.monthly_top100_status where month=mo);end if;
 if p_apply and (status='ready' or (status='possible' and coalesce((j->>'override')::boolean,false))) then
  if proposed then
   perform pg_advisory_xact_lock(hashtext('takeout-new:'||k||'|'||lower(artist)||'|'||lower(title)));
   -- Recheck identity under lock; do not create a duplicate if another import registered it.
   if k='song' then
    if exists(select 1 from public.song_listening_records s where lower(btrim(s.artist_name))=lower(artist) and lower(btrim(s.title))=lower(title)) then raise exception '대상 다시 분석 필요';end if;
    insert into public.song_listening_records(artist_name,title,total_plays,is_active) values(artist,title,0,true) returning id into tid;
   elsif k='album' then
    if exists(select 1 from public.album_records a where a.format in ('CD','LP','CASSETTE','DIGITAL') and lower(btrim(a.artist))=lower(artist) and lower(btrim(a.title))=lower(title)) then raise exception '대상 다시 분석 필요';end if;
    insert into public.album_records(artist,title,format,published) values(artist,title,'DIGITAL',false) returning id into tid;
   else
    if exists(select 1 from public.classical_records r where r.edition='YouTube: '||video) then raise exception '대상 다시 분석 필요';end if;
    insert into public.classical_records(composer,work_title,movement,performer,conductor,orchestra,edition) values(artist,title,'','','','','YouTube: '||video) returning id into tid;
   end if;
  end if;
  insert into public.takeout_play_imports(video_id,watched_at,account_label,kind,target_id) values(video,ts,btrim(p_account),k,tid) on conflict do nothing;
  get diagnostics n=row_count;
  if n=0 then raise exception '중복 재검사 필요';end if;
  if k='song' then
   update public.song_listening_records set total_plays=total_plays+1,last_played_on=greatest(last_played_on,d) where id=tid;
   insert into public.monthly_song_play_counts(song_id,month,play_count) values(tid,mo,1) on conflict(song_id,month) do update set play_count=public.monthly_song_play_counts.play_count+1;
  elsif k='album' then
   insert into public.album_private(album_id,play_count,last_consumed_on) values(tid,1,d) on conflict(album_id) do update set play_count=public.album_private.play_count+1,last_consumed_on=greatest(public.album_private.last_consumed_on,d);
   insert into public.monthly_play_counts(album_id,month,play_count) values(tid,mo,1) on conflict(album_id,month) do update set play_count=public.monthly_play_counts.play_count+1;
  else
   select * into rec from public.classical_records where id=tid;
   insert into public.classical_events(record_id,kind,subject_key,label,detail,delta,recorded_at) values(tid,'PLAY',tid::text,rec.work_title,rec.composer||' · YouTube: '||video,1,ts);
  end if;
  status:='applied';reason:='저장 완료';
 end if;
 end if;
 end if;
 result:=result||jsonb_build_array(jsonb_build_object('video',video,'time',j->>'time','status',status,'reason',reason,'target',tid,'new_target',proposed,'archived_month',archive_exists));
 exception when others then
 result:=result||jsonb_build_array(jsonb_build_object('video',j->>'video','time',j->>'time','status','error','reason',sqlerrm));
 end;
end loop;
return result;
end $$;
revoke all on function collection_recovery.takeout_import(jsonb,text,boolean) from public,anon,authenticated;
grant execute on function collection_recovery.takeout_import(jsonb,text,boolean) to authenticated;
create or replace function public.takeout_import(p_rows jsonb,p_account text,p_apply boolean default false) returns jsonb language sql security invoker set search_path='' as $$select collection_recovery.takeout_import(p_rows,p_account,p_apply)$$;
revoke all on function public.takeout_import(jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.takeout_import(jsonb,text,boolean) to authenticated;

create table collection_recovery.takeout_rank_revisions(
 id bigint generated always as identity primary key,
 month date not null, kind text not null check(kind in ('song','album')),
 previous_rows jsonb not null, revised_at timestamptz not null default now(), revised_by uuid not null
);
alter table collection_recovery.takeout_rank_revisions enable row level security;
revoke all on collection_recovery.takeout_rank_revisions from public,anon,authenticated;
create or replace function collection_recovery.takeout_revise_ranks(p_month date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare old_rows jsonb; new_rows jsonb; song_n int:=0; album_n int:=0; k text; 
begin
if auth.uid() is null or not public.is_collection_admin() then raise exception 'Administrator required' using errcode='42501';end if;
if p_month is null or extract(day from p_month)<>1 or p_month>=date_trunc('month',now() at time zone 'Asia/Seoul')::date then raise exception '종료된 월만 정정 가능';end if;
foreach k in array array['song','album'] loop
 if not exists(select 1 from public.takeout_play_imports x where x.kind=k and x.watched_at>=p_month::timestamp at time zone 'Asia/Seoul' and x.watched_at<(p_month+interval '1 month') at time zone 'Asia/Seoul') then continue;end if;
 if k='song' then
  perform pg_advisory_xact_lock(hashtext('collection-songs'),(p_month-date '2000-01-01')::int);
  if not exists(select 1 from public.monthly_song_top100_status where month=p_month) then continue;end if;
  select coalesce(jsonb_agg(to_jsonb(a) order by rank),'[]'::jsonb) into old_rows from public.monthly_song_top100_archive a where month=p_month;
  select coalesce(jsonb_agg(to_jsonb(t) order by rank),'[]'::jsonb) into new_rows from (select p_month as month,row_number() over(order by m.play_count desc,s.title collate "C",s.id)::int as rank,s.id as song_id,s.artist_name,s.title,s.album_title,s.genre,s.origin_scope,m.play_count from public.monthly_song_play_counts m join public.song_listening_records s on s.id=m.song_id where m.month=p_month and m.play_count>0 and (s.rank_excluded_from is null or p_month<s.rank_excluded_from) order by m.play_count desc,s.title collate "C",s.id limit 100) t;
  if old_rows=new_rows then continue;end if;
  insert into collection_recovery.takeout_rank_revisions(month,kind,previous_rows,revised_by) values(p_month,k,old_rows,auth.uid());
  delete from public.monthly_song_top100_archive where month=p_month;
  insert into public.monthly_song_top100_archive select * from jsonb_populate_recordset(null::public.monthly_song_top100_archive,new_rows);
  get diagnostics song_n=row_count;
 else
  perform pg_advisory_xact_lock(hashtext('collection-albums'),(p_month-date '2000-01-01')::int);
  if not exists(select 1 from public.monthly_top100_status where month=p_month) then continue;end if;
  select coalesce(jsonb_agg(to_jsonb(a) order by rank),'[]'::jsonb) into old_rows from public.monthly_top100_archive a where month=p_month and kind='MUSIC';
  select coalesce(jsonb_agg(to_jsonb(t) order by rank),'[]'::jsonb) into new_rows from (select p_month as month,'MUSIC'::text as kind,row_number() over(order by m.play_count desc,a.title collate "C",a.id)::int as rank,a.id as album_id,a.artist,a.title,a.format,a.genre,a.origin_scope,m.play_count from public.monthly_play_counts m join public.album_records a on a.id=m.album_id where m.month=p_month and m.play_count>0 and a.format in ('LP','CD','CASSETTE','DIGITAL') order by m.play_count desc,a.title collate "C",a.id limit 100) t;
  if old_rows=new_rows then continue;end if;
  insert into collection_recovery.takeout_rank_revisions(month,kind,previous_rows,revised_by) values(p_month,k,old_rows,auth.uid());
  delete from public.monthly_top100_archive where month=p_month and kind='MUSIC';
  insert into public.monthly_top100_archive select * from jsonb_populate_recordset(null::public.monthly_top100_archive,new_rows);
  get diagnostics album_n=row_count;
 end if;
end loop;
return jsonb_build_object('songs',song_n,'albums',album_n);
end $$;
revoke all on function collection_recovery.takeout_revise_ranks(date) from public,anon,authenticated;
grant execute on function collection_recovery.takeout_revise_ranks(date) to authenticated;
create or replace function public.takeout_revise_ranks(p_month date) returns jsonb language sql security invoker set search_path='' as $$select collection_recovery.takeout_revise_ranks(p_month)$$;
revoke all on function public.takeout_revise_ranks(date) from public,anon,authenticated;
grant execute on function public.takeout_revise_ranks(date) to authenticated;
