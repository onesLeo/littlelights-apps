-- Best time to post: hourly anonymous counters for Studio Insights.
-- NOT YET APPLIED: needs Taman's approval. Apply once: Supabase Dashboard -> SQL Editor -> paste -> Run
-- (or `supabase db push`). Safe to run twice (create if not exists / create or replace). Nothing is dropped,
-- renamed or changed in the existing tables: public.post_stats and public.site_daily_stats keep working as before.
--
-- What is stored: plain numbers per (post or page, UTC day, UTC hour, two-letter country). Nothing about the
-- visitor: no IP, user id, user agent, cookie, localStorage id or fingerprint. The country is the two-letter code
-- Cloudflare works out from the connection ('XX' when unknown), the same thing download_stats already stores.
-- Hours are stored in UTC; the Studio shows them as WITA (UTC+8), WIB (UTC+7) or US Eastern (DST-aware).
--
-- Until this is applied the site and the Studio keep working: /api/stat falls back to the old two-argument
-- increment_post_stat, and the Studio's "Best time to post" panel shows its empty state.

-- 1) Hourly play/read/tap counters, written by /api/stat.
create table if not exists public.post_stats_hourly (
  post_id text not null check (post_id ~ '^(reel|audio|devotion|verse|story|action):[a-z0-9-]{1,80}$'),
  day date not null,
  hour smallint not null check (hour between 0 and 23),
  country text not null default 'XX' check (country ~ '^[A-Z]{2}$'),
  event text not null check (event in ('started', 'finished', 'read_end', 'love', 'unlove', 'share', 'save', 'click')),
  count bigint not null default 0 check (count >= 0),
  primary key (post_id, day, hour, country, event)
);

alter table public.post_stats_hourly enable row level security;
-- Only the team can read. Nobody writes directly (no insert/update/delete policies; the function below does it).
drop policy if exists "Team reads hourly post stats" on public.post_stats_hourly;
create policy "Team reads hourly post stats" on public.post_stats_hourly for select using (private.is_team());
revoke all on public.post_stats_hourly from anon, authenticated;
grant select on public.post_stats_hourly to authenticated;

-- Same rules as the two-argument increment_post_stat (valid ids and events, a day never passes 10,000 per post
-- and event, unlove never takes the love total below zero), and it also adds 1 to the hourly bucket. The old
-- post_stats total is still written, so every existing number and the public love counts stay exactly as before.
create or replace function public.increment_post_stat(p_post_id text, p_event text, p_country text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  stamp timestamp := (now() at time zone 'utc');
  today date := stamp::date;
  hr smallint := extract(hour from stamp)::smallint;
  ctry text := case when p_country ~ '^[A-Z]{2}$' then p_country else 'XX' end;
  net bigint;
  todays bigint;
begin
  if p_post_id is null or p_post_id !~ '^(reel|audio|devotion|verse|story|action):[a-z0-9-]{1,80}$'
     or p_event is null or p_event not in ('started', 'finished', 'read_end', 'love', 'unlove', 'share', 'save', 'click') then
    raise exception 'invalid post stat';
  end if;

  if p_event <> 'unlove' then
    select coalesce(sum(count), 0) into todays
    from public.post_stats
    where post_id = p_post_id and event = p_event and day = today;
    if todays >= 10000 then
      return;
    end if;
  end if;

  if p_event = 'unlove' then
    select greatest(0, coalesce(sum(case
      when event = 'love' then count
      when event = 'unlove' then -count
      else 0 end), 0))
    into net
    from public.post_stats
    where post_id = p_post_id;
    if net <= 0 then
      return;
    end if;
  end if;

  insert into public.post_stats (post_id, day, event, count)
  values (p_post_id, today, p_event, 1)
  on conflict (post_id, day, event) do update set count = public.post_stats.count + 1;

  insert into public.post_stats_hourly (post_id, day, hour, country, event, count)
  values (p_post_id, today, hr, ctry, p_event, 1)
  on conflict (post_id, day, hour, country, event) do update set count = public.post_stats_hourly.count + 1;
end;
$$;
revoke all on function public.increment_post_stat(text, text, text) from public;
grant execute on function public.increment_post_stat(text, text, text) to anon, authenticated;

-- 2) Hourly page loads by country, copied nightly from Cloudflare Web Analytics by workers/analytics-snapshot
--    (yesterday only, while Cloudflare still has it unsampled). Totals only: no IPs, no visitor ids.
create table if not exists public.site_hourly_stats (
  day date not null,
  hour smallint not null check (hour between 0 and 23),
  country text not null check (country ~ '^[A-Z]{2}$'),
  views bigint not null check (views >= 0),
  visits bigint not null default 0 check (visits >= 0),
  primary key (day, hour, country)
);

alter table public.site_hourly_stats enable row level security;
drop policy if exists "Team reads hourly site stats" on public.site_hourly_stats;
create policy "Team reads hourly site stats" on public.site_hourly_stats for select using (private.is_team());
revoke all on public.site_hourly_stats from anon, authenticated;
grant select on public.site_hourly_stats to authenticated;

-- Replaces one finished UTC day of hourly rows in one transaction (so re-running a day is idempotent).
-- Uses the same secret as save_site_daily_stats (private.analytics_ingest); does nothing without it.
create or replace function public.save_site_hourly_stats(p_secret text, p_day date, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if p_secret is null or length(p_secret) < 32 or not exists (
    select 1 from private.analytics_ingest where secret_hash = extensions.digest(p_secret, 'sha256')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_day is null or p_day >= (now() at time zone 'utc')::date or p_day < date '2020-01-01' then
    raise exception 'only finished UTC days can be saved';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5000 then
    raise exception 'rows must be an array of at most 5000';
  end if;
  delete from public.site_hourly_stats where day = p_day;
  insert into public.site_hourly_stats (day, hour, country, views, visits)
  select p_day, r.hour::smallint,
         case when r.country ~ '^[A-Z]{2}$' then r.country else 'XX' end,
         sum(r.views), sum(coalesce(r.visits, 0))
  from jsonb_to_recordset(p_rows) as r(hour integer, country text, views bigint, visits bigint)
  where r.hour between 0 and 23 and r.views >= 0
  group by r.hour, case when r.country ~ '^[A-Z]{2}$' then r.country else 'XX' end;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.save_site_hourly_stats(text, date, jsonb) from public;
grant execute on function public.save_site_hourly_stats(text, date, jsonb) to anon, authenticated;
