// GET /api/timing — Studio Insights "Best time to post" (team only).
// Hourly anonymous counts for the last 90 UTC days, read as the signed-in user (RLS: team only):
//   pages:  public.site_hourly_stats  [day, hour, country, views]            (nightly copy of Cloudflare, one UTC hour each)
//   events: public.post_stats_hourly  [post_id, day, hour, country, event, count]
//   daily:  public.post_stats         [post_id, day, event, count]  (fallback for posts published before hourly counts began,
//                                       so the 48-hour table can still say something; whole UTC days, approximate)
// A table that doesn't exist yet (the database update isn't applied) is reported as { pages: null } / { events: null }
// and the Studio shows its empty state. Nothing is written; responses are private and never cached.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../../lib/edge.mjs';
import { teamMember } from './insights.js';
import { dayOf, addDays } from '../../lib/site-analytics.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' }
});

const DAYS = 90;
// PostgREST returns at most 1000 rows per request, so page through. null = the table isn't there (yet).
async function pagedRows(token, path, fetchImpl, maxPages = 40) {
  const out = [], size = 1000;
  for (let page = 0; page < maxPages; page++) {
    const r = await fetchImpl(SUPABASE_URL + '/rest/v1/' + path + (path.includes('?') ? '&' : '?') + 'limit=' + size + '&offset=' + page * size,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token } });
    if (!r.ok) return page === 0 ? null : out;
    const rows = await r.json();
    out.push(...rows);
    if (rows.length < size) break;
  }
  return out;
}

export async function timing(context, fetchImpl = fetch) {
  const { request } = context;
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Sign in to the Studio first.' }, 401);
  let member;
  try { member = await teamMember(token, fetchImpl); } catch { member = null; }
  if (!member) return json({ error: 'This account isn’t on the Salt and Light team.' }, 403);

  const now = Date.now(), since = addDays(dayOf(now), -(DAYS - 1));
  let pages = null, events = null, daily = null;
  try {
    const p = await pagedRows(token, 'site_hourly_stats?select=day,hour,country,views&day=gte.' + since + '&order=day,hour,country', fetchImpl);
    pages = p && p.map((r) => [r.day, r.hour, r.country, Number(r.views) || 0]);
    const e = await pagedRows(token, 'post_stats_hourly?select=post_id,day,hour,country,event,count&day=gte.' + since + '&order=day,hour,post_id', fetchImpl);
    events = e && e.map((r) => [r.post_id, r.day, r.hour, r.country, r.event, Number(r.count) || 0]);
    const d = await pagedRows(token, 'post_stats?select=post_id,day,event,count&day=gte.' + since + '&order=day,post_id', fetchImpl);
    daily = d && d.map((r) => [r.post_id, r.day, r.event, Number(r.count) || 0]);
  } catch {
    return json({ error: 'Couldn’t read the hourly counts. Try again in a moment.' }, 502);
  }
  return json({ now, since, days: DAYS, pages, events, daily });
}

export const onRequestGet = (context) => timing(context);
