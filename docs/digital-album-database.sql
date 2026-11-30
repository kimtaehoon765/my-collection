-- Digital album listening: private listening records, not physical possessions.
alter table public.album_records drop constraint album_records_format_check;
alter table public.album_records add constraint album_records_format_check check (format in ('LP','CD','CASSETTE','DVD','BLURAY','DIGITAL'));
alter table public.album_records add constraint digital_album_private_check check (format <> 'DIGITAL' or (published is false and nullif(btrim(artist),'') is not null));
create unique index album_records_digital_identity_uq on public.album_records (lower(btrim(artist)),lower(btrim(title))) where format='DIGITAL';

CREATE OR REPLACE FUNCTION public.archive_monthly_top100(p_month date)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_count integer;v_new integer;
begin
if not (select public.is_collection_admin()) then raise exception 'Unauthorized' using errcode='42501';end if;
if p_month is null or extract(day from p_month)<>1 or p_month>=date_trunc('month',now() at time zone 'Asia/Seoul')::date then raise exception 'Invalid finished month';end if;
perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('collection-albums'),(p_month-date '2000-01-01')::integer);
insert into public.monthly_top100_status(month) values(p_month) on conflict do nothing;
get diagnostics v_new=row_count;
if v_new=0 then return 0;end if;
with ranked as(select m.album_id,a.artist,a.title,a.format,a.genre,a.origin_scope,m.play_count,
case when a.format in ('LP','CD','CASSETTE','DIGITAL') then 'MUSIC' else 'VIDEO' end as kind,
row_number() over(partition by case when a.format in ('LP','CD','CASSETTE','DIGITAL') then 'MUSIC' else 'VIDEO' end order by m.play_count desc,a.title collate "C",m.album_id) as position
from public.monthly_play_counts m join public.album_records a on a.id=m.album_id where m.month=p_month and m.play_count>0)
insert into public.monthly_top100_archive(month,kind,rank,album_id,artist,title,format,genre,origin_scope,play_count)
select p_month,kind,position::integer,album_id,artist,title,format,genre,origin_scope,play_count from ranked where position<=100;
get diagnostics v_count=row_count;return v_count;end $function$;

CREATE OR REPLACE FUNCTION public.record_album_track_batch(p_album_id uuid, p_tracks jsonb, p_include_album boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare a public.album_records%rowtype; t text; sid uuid; n integer:=0; hits integer; artist_key text;
begin
 if not (select public.is_collection_admin()) then raise exception 'Unauthorized' using errcode='42501'; end if;
 if p_include_album is null or p_tracks is null or jsonb_typeof(p_tracks)<>'array' then raise exception 'Invalid track list'; end if;
 if jsonb_array_length(p_tracks) not between 1 and 500 then raise exception 'Invalid track count'; end if;
 select * into a from public.album_records where id=p_album_id;
 if not found or a.format not in ('LP','CD','CASSETTE','DIGITAL') then raise exception 'Music album not found'; end if;
 artist_key:=case when lower(regexp_replace(trim(a.artist),'[[:space:]]','','g')) in ('redvelvet','레드벨벳') then '레드벨벳' else lower(trim(a.artist)) end;
 perform pg_advisory_xact_lock(hashtextextended('album-track-batch:'||artist_key,0));
 for t in select distinct on (lower(trim(value))) trim(value) from jsonb_array_elements_text(p_tracks) order by lower(trim(value)),trim(value) loop
   if t is null or char_length(t) not between 1 and 250 then raise exception 'Invalid track title'; end if;
   select count(*),min(s.id::text)::uuid into hits,sid from public.song_listening_records s
   where lower(trim(s.title))=lower(t) and (case when lower(regexp_replace(trim(s.artist_name),'[[:space:]]','','g')) in ('redvelvet','레드벨벳') then '레드벨벳' else lower(trim(s.artist_name)) end)=artist_key;
   if hits>1 then raise exception 'Duplicate song records: %',t; end if;
   if sid is null then
     insert into public.song_listening_records(artist_name,title,album_title,genre,origin_scope) values(case when artist_key='레드벨벳' then '레드벨벳' else a.artist end,t,a.title,a.genre,coalesce(a.origin_scope,'UNCLASSIFIED')) returning id into sid;
   end if;
   perform public.record_song_play(sid);
   n:=n+1;
 end loop;
 if p_include_album then perform public.record_media_play(p_album_id); end if;
 return n;
end $function$;
