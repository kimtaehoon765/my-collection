create table public.live_video_events (
 video_id text not null check(video_id ~ '^[A-Za-z0-9_-]{11}$'),
 watched_at timestamptz not null,
 artist text not null check(length(btrim(artist)) between 1 and 200),
 title text not null check(length(btrim(title)) between 1 and 500),
 account_label text not null default '기본 계정' check(length(btrim(account_label)) between 1 and 80),
 imported_at timestamptz not null default now(),
 primary key(video_id,watched_at)
);
alter table public.live_video_events enable row level security;
revoke all on public.live_video_events from public,anon,authenticated;
grant select,insert on public.live_video_events to authenticated;
create policy live_video_admin_select on public.live_video_events for select to authenticated using ((select public.is_collection_admin()));
create policy live_video_admin_insert on public.live_video_events for insert to authenticated with check ((select public.is_collection_admin()));
create index live_video_watched_idx on public.live_video_events(watched_at desc,video_id);
create function public.live_video_import(p_rows jsonb,p_account text,p_apply boolean default false) returns jsonb language plpgsql security invoker set search_path='' as $$
declare j jsonb; v text; t timestamptz; a text; b text; st text; n int; result jsonb:='[]';
begin
 if auth.uid() is null or not public.is_collection_admin() then raise exception 'Administrator required' using errcode='42501';end if;
 if p_account is null or length(btrim(p_account)) not between 1 and 80 or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>200 then raise exception 'Invalid batch';end if;
 for j in select value from jsonb_array_elements(p_rows) loop
 begin
 v:=j->>'video';t:=(j->>'time')::timestamptz;a:=btrim(j->>'artist');b:=btrim(j->>'title');
 if v is null or v !~ '^[A-Za-z0-9_-]{11}$' or t is null or t>now()+interval '5 minutes' or a is null or b is null or length(a) not between 1 and 200 or length(b) not between 1 and 500 then raise exception 'Invalid event';end if;
 if exists(select 1 from public.live_video_events x where x.video_id=v and x.watched_at=t) then st:='duplicate';
 elsif p_apply then
 insert into public.live_video_events(video_id,watched_at,artist,title,account_label) values(v,t,a,b,btrim(p_account)) on conflict do nothing;
 get diagnostics n=row_count;st:=case when n=1 then 'applied' else 'duplicate' end;
 else st:='ready';end if;
 result:=result||jsonb_build_array(jsonb_build_object('video',v,'time',j->>'time','status',st,'reason','라이브 영상 독립 집계','archived_month',false));
 exception when others then result:=result||jsonb_build_array(jsonb_build_object('video',j->>'video','time',j->>'time','status','error','reason',sqlerrm));end;
 end loop;
 return result;
end $$;
revoke all on function public.live_video_import(jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.live_video_import(jsonb,text,boolean) to authenticated;