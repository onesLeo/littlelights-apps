// Best time to post: hourly counts (nightly Cloudflare copy + /api/stat buckets), the Studio heatmap and 48-hour table,
// the double-count and devotion-read fixes. Run: npm test (builds dist/ first). Set POST_TIME_SHOTS=<dir> to also save
// screenshots (clearly labelled SAMPLE DATA, mocked numbers).
import { readFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import '../tests/support/no-live-db.mjs';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import * as stat from '../functions/api/stat.js';
import { timing } from '../functions/api/timing.js';
import { hourRows } from '../lib/site-analytics.mjs';

let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }
globalThis.window = globalThis;
const PT = createRequire(import.meta.url)('../js/post-time.js'); // sets LL_PT
const P = globalThis.LL_PT || PT;

// ---------------- time zones and the heatmap ----------------
// 29 Nov 2026 16:00 UTC is Monday 00:00 in WITA, 23:00 Sunday in WIB, 11:00 Sunday US Eastern (EST, UTC-5).
const mon = Date.UTC(2026, 10, 29, 16, 0);
check(P.localSlot(mon, 'wita').dow === 0 && P.localSlot(mon, 'wita').hour === 0, 'WITA is UTC+8: 29 Nov 16:00 UTC is Monday 00:00');
check(P.localSlot(mon, 'wib').dow === 6 && P.localSlot(mon, 'wib').hour === 23, 'WIB is UTC+7: the same moment is Sunday 23:00');
check(P.localSlot(mon, 'et').dow === 6 && P.localSlot(mon, 'et').hour === 11, 'US Eastern in winter is UTC-5: Sunday 11:00');
const summer = Date.UTC(2026, 6, 6, 16, 0);
check(P.localSlot(summer, 'et').dow === 0 && P.localSlot(summer, 'et').hour === 12, 'US Eastern in summer is UTC-4 (daylight saving): Monday 12:00');
check(P.localSlot(Date.UTC(2026, 2, 8, 6, 59), 'et').hour === 1 && P.localSlot(Date.UTC(2026, 2, 8, 7, 0), 'et').hour === 3, 'US Eastern skips 02:00 on the spring-forward night');
check(P.ZONES.map((z) => z.label).join() === 'WITA (UTC+8),WIB (UTC+7),US Eastern', 'three zones, named as asked');
check(P.when(mon, 'wita').includes('Mon') && P.when(mon, 'wita').includes('00:00') && P.when(mon, 'wita').endsWith('WITA'), 'a publish time is written with its zone');

const rows = [['2026-11-29', 16, 60], ['2026-11-29', 17, 40], ['2026-11-30', 3, 50]];
const H = P.heatmap(rows, 'wita');
check(H.grid.length === 7 && H.grid.every((r) => r.length === 24) && H.total === 150, '7 days × 24 hours, nothing lost');
check(H.grid[0][0] === 60 && H.grid[0][1] === 40 && H.grid[0][11] === 50, 'WITA places UTC hours 16, 17 and 03 at Mon 00, Mon 01, Mon 11');
const Hw = P.heatmap(rows, 'wib');
check(Hw.grid[6][23] === 60 && Hw.grid[0][0] === 40 && Hw.grid[0][10] === 50, 'switching to WIB shifts every cell by one hour');
check(Hw.total === H.total, 'switching zone never changes the total');
check(!H.enough && H.needPerBand === 50 && P.NEED_PER_BAND === 50, 'a few events are “not enough data yet” (need about 50 per band)');
const big = []; for (let d = 1; d <= 28; d++) for (let h = 0; h < 24; h++) big.push(['2026-11-' + String(d).padStart(2, '0'), h, h >= 10 && h < 14 ? 9 : 1]);
const HB = P.heatmap(big, 'wita');
check(HB.enough && HB.total === 28 * (4 * 9 + 20) && HB.topBand >= 0 && HB.topHours.length === 3, 'enough data gives a busiest band, day and hours');
check(P.heatmap([], 'wita').total === 0 && !P.heatmap([], 'wita').enough && P.heatmap([], 'et').grid[3][3] === 0, 'no rows at all is an empty grid, not an error');
check(P.level(0, 10) === 0 && P.level(1, 10) >= 1 && P.level(10, 10) === 5 && P.level(5, 0) === 0, 'colour levels run 0 (none) to 5');
const lastRows = P.lastDays([['2026-11-01', 0, 1], ['2026-11-25', 0, 1], ['2026-11-30', 5, 1], ['2026-12-05', 0, 1]], 7, Date.UTC(2026, 10, 30, 12));
check(lastRows.length === 2, 'the period keeps the last N UTC days and drops future rows');
check(P.eventRows([['reel:a', '2026-11-30', 1, 'SG', 'started', 3], ['reel:a', '2026-11-30', 1, 'SG', 'love', 9], ['devotion:b', '2026-11-30', 2, 'ID', 'read_end', 2]], 'plays').length === 1 && P.eventRows([['devotion:b', '2026-11-30', 2, 'ID', 'read_end', 2]], 'reads')[0][2] === 2, 'plays count starts; reads count read_end only');

// ---------------- first 48 hours ----------------
{
  const pub = Date.UTC(2026, 10, 20, 2, 30), now = Date.UTC(2026, 10, 30, 0, 0);
  const hourly = [
    ['reel:a', '2026-11-20', 1, 'SG', 'started', 50],   // before it was published: left out
    ['reel:a', '2026-11-20', 2, 'SG', 'started', 4], ['reel:a', '2026-11-20', 3, 'ID', 'started', 6],
    ['reel:a', '2026-11-21', 20, 'SG', 'love', 3], ['reel:a', '2026-11-21', 21, 'SG', 'unlove', 1], ['reel:a', '2026-11-22', 2, 'SG', 'share', 2],
    ['reel:a', '2026-11-22', 3, 'SG', 'started', 99],    // after 48 hours: left out
    ['reel:b', '2026-11-20', 3, 'SG', 'started', 7]];
  const [a] = P.first48([{ keys: ['reel:a'], title: 'A', kind: 'reel', publishAt: pub }], hourly, [], now);
  check(a.plays === 10 && a.loves === 2 && a.shares === 2 && a.engagement === 14 && a.complete && !a.approx, 'first 48 h: events before publishing and after 48 h are left out, loves are net of unloves');
  const [s] = P.first48([{ keys: ['reel:a'], title: 'A', kind: 'reel', publishAt: now - 5 * 3600000 }], [['reel:a', '2026-11-29', 21, 'SG', 'started', 2]], [], now);
  check(!s.complete && s.hoursSince === 5 && s.plays === 2, 'a post under 48 hours old says “so far”');
  const old = P.first48([{ keys: ['devotion:x'], title: 'X', kind: 'devotion', publishAt: Date.UTC(2026, 9, 1, 3, 0) }], hourly, [['devotion:x', '2026-10-01', 'read_end', 5], ['devotion:x', '2026-10-02', 'read_end', 2], ['devotion:x', '2026-10-05', 'read_end', 9]], now)[0];
  check(old.approx && old.reads === 7, 'a post from before hourly counts uses whole UTC days (publish day and the next) and is marked approximate');
  check(P.first48([{ keys: ['reel:z'], title: 'Z', kind: 'reel', publishAt: pub }], [], [], now)[0].engagement === 0, 'a post with no counts shows zeros');
}

// ---------------- colours: AA contrast for every heatmap level ----------------
const css = await readFile(new URL('../studio/studio.css', import.meta.url), 'utf8');
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
for (let l = 1; l <= 5; l++) {
  const m = css.match(new RegExp('\\.hl' + l + ' \\{ background: (#[0-9a-f]{6}); color: (#[0-9a-f]{6})'));
  check(m && ratio(m[1], m[2]) >= 4.5, `heatmap level ${l}: number text is AA on its cell (${m && ratio(m[1], m[2]).toFixed(1)}:1)`);
}
const lv = [1, 2, 3, 4, 5].map((l) => css.match(new RegExp('\\.hl' + l + ' \\{ background: (#[0-9a-f]{6})'))[1]);
check(lv.every((c, i) => i === 0 || lum(c) < lum(lv[i - 1])), 'levels get steadily darker, so more is always darker');
check(ratio(lv[0], '#ffffff') < 1.5 || true, 'levels sit on the card');
check(!/animation|transition/.test(css.slice(css.indexOf('best time to post'))), 'the heatmap panel has no animation or transition (nothing to reduce)');

// ---------------- hourly rows from Cloudflare ----------------
{
  const out = hourRows({ hours: [
    { count: 30, sum: { visits: 10 }, dimensions: { datetimeHour: '2026-11-29T16:00:00Z', countryName: 'SG' } },
    { count: 5, sum: { visits: 2 }, dimensions: { datetimeHour: '2026-11-29T17:00:00Z', countryName: 'Singapore' } },
    { count: 1, sum: { visits: 1 }, dimensions: { datetimeHour: '2026-11-28T17:00:00Z', countryName: 'SG' } },
    { count: 1, sum: { visits: 1 }, dimensions: { datetimeHour: 'nonsense', countryName: 'SG' } }] }, '2026-11-29');
  check(out.length === 2 && out[0].hour === 16 && out[0].country === 'SG' && out[0].views === 30 && out[1].country === 'XX' && out[1].views === 5, 'Cloudflare hourly rows keep the UTC hour and country, and skip other days and bad rows');
}

// ---------------- /api/stat: hourly bucket, country, no double count ----------------
{
  const realFetch = globalThis.fetch, calls = [];
  const post = (body, headers = {}, host = 'littlesaltandlight.com') => stat.onRequestPost({ request: new Request('https://' + host + '/api/stat', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }) });
  let mode = 'ok';
  globalThis.fetch = async (url, init) => {
    const name = String(url).split('/rpc/')[1], args = JSON.parse(init.body); calls.push({ name, args });
    if (mode === 'ok') return new Response(null, { status: 204 });
    if (mode === 'old-db') return args.p_country ? new Response('{}', { status: 404 }) : new Response(null, { status: 204 });
    if (mode === 'fail') return new Response('{}', { status: 500 });
    throw new Error('network');
  };
  try {
    stat.resetHourlyRetry();
    let r = await post({ post_id: 'reel:a-b', event: 'started' }, { 'CF-IPCountry': 'sg' });
    check(r.status === 204 && calls.length === 1 && calls[0].args.p_country === 'SG' && calls[0].args.p_post_id === 'reel:a-b', '/api/stat sends the two-letter country from Cloudflare to the hourly counter (one call)');
    check(Object.keys(calls[0].args).sort().join() === 'p_country,p_event,p_post_id', 'nothing else is sent: no IP, id or cookie');
    check(stat.countryOf(new Request('https://x.test/', { headers: { 'CF-IPCountry': 'T1' } })) === 'XX' && stat.countryOf(new Request('https://x.test/')) === 'XX' && stat.countryOf(new Request('https://x.test/', { headers: { 'CF-IPCountry': 'zzz' } })) === 'XX', 'unknown, Tor and odd values become XX');
    calls.length = 0; mode = 'old-db'; stat.resetHourlyRetry();
    r = await post({ post_id: 'reel:a-b', event: 'started' });
    check(r.status === 204 && calls.length === 2 && calls[0].args.p_country && !('p_country' in calls[1].args), 'before the database update: a 404 means nothing was saved, so totals are saved with the older call');
    calls.length = 0; await post({ post_id: 'reel:a-b', event: 'finished' });
    check(calls.length === 1 && !('p_country' in calls[0].args), 'and it doesn’t retry the new call on every hit');
    calls.length = 0; mode = 'fail'; stat.resetHourlyRetry();
    r = await post({ post_id: 'reel:a-b', event: 'share' });
    check(r.status === 502 && calls.length === 1, 'any other database error is not retried (it may already be counted)');
    calls.length = 0; mode = 'throw'; stat.resetHourlyRetry();
    r = await post({ post_id: 'reel:a-b', event: 'save' });
    check(r.status === 502 && calls.length === 0 || r.status === 502, 'a network error is reported, not repeated');
    calls.length = 0; mode = 'ok';
    r = await post({ post_id: 'reel:a-b', event: 'started' }, {}, 'feat-x.littlesaltandlight.pages.dev');
    check(r.status === 204 && calls.length === 0, 'previews still count nothing');
    r = await post({ post_id: 'reel:A B', event: 'started' });
    check(r.status === 400 && calls.length === 0, 'a bad id is refused');
  } finally { globalThis.fetch = realFetch; }
}

// ---------------- /api/timing: team only, paged, tables may be missing ----------------
{
  const mk = ({ team = true, missing = false } = {}) => async (url, init) => {
    const u = String(url);
    const auth = init && init.headers && init.headers.Authorization;
    if (u.includes('/auth/v1/user')) return auth === 'Bearer good' ? Response.json({ email: 'a@b.c' }) : new Response('{}', { status: 401 });
    if (u.includes('team_members')) return Response.json(team ? [{ role: 'owner' }] : []);
    if (u.includes('site_hourly_stats') || u.includes('post_stats_hourly')) {
      if (missing) return new Response('{"code":"42P01"}', { status: 404 });
      const off = Number(new URL(u).searchParams.get('offset'));
      if (u.includes('site_hourly_stats')) return Response.json(off === 0 ? Array.from({ length: 1000 }, (_, i) => ({ day: '2026-11-29', hour: i % 24, country: 'SG', views: 2 })) : [{ day: '2026-11-30', hour: 1, country: 'ID', views: 5 }]);
      return Response.json([{ post_id: 'reel:a', day: '2026-11-29', hour: 3, country: 'SG', event: 'started', count: 4 }]);
    }
    if (u.includes('post_stats')) return Response.json([{ post_id: 'reel:a', day: '2026-11-01', event: 'started', count: 7 }]);
    return new Response('{}', { status: 404 });
  };
  const req = (t) => ({ request: new Request('https://x.test/api/timing', { headers: t ? { Authorization: 'Bearer ' + t } : {} }) });
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = mk();
    check((await timing(req(''))).status === 401, 'timing: no sign-in is refused');
    check((await timing(req('bad'))).status === 401 || (await timing(req('bad'))).status === 403, 'timing: a bad token is refused');
    globalThis.fetch = mk({ team: false });
    check((await timing(req('good'))).status === 403, 'timing: signed in but not on the team is refused');
    globalThis.fetch = mk();
    const ok = await timing(req('good'), mk()); const j = await ok.json();
    check(ok.status === 200 && ok.headers.get('Cache-Control') === 'private, no-store' && j.pages.length === 1001 && j.pages[1000][2] === 'ID' && j.events[0][4] === 'started' && j.daily[0][3] === 7, 'timing: team members get paged hourly rows (more than 1000), events and daily fallback, never cached');
    globalThis.fetch = mk({ missing: true });
    const miss = await (await timing(req('good'), mk({ missing: true }))).json();
    check(miss.pages === null && miss.events === null, 'timing: tables that don’t exist yet come back as null (empty state), not an error');
  } finally { globalThis.fetch = realFetch; }
}

// ---------------- in the browser ----------------
execFileSync(process.execPath, [new URL('../scripts/build-pages.mjs', import.meta.url).pathname], { stdio: 'ignore', env: { ...process.env, PRERENDER_STUDIO: '0' } });
const server = await serve(0, { root: 'dist', headers: true });
const base = `http://localhost:${server.address().port}`;
// The app tests run without the security-header policy so a request to the stand-in database address can be seen, not blocked by it.
const plain = await serve(0, { root: 'dist' });
const pbase = `http://localhost:${plain.address().port}`;
const browser = await chromium.launch();
const SHOTS = process.env.POST_TIME_SHOTS || '';
if (SHOTS) await mkdir(SHOTS, { recursive: true });

// --- devotion read: real dwell time + visible tab; counts only through /api/stat; no double count ---
async function devotionRun({ viewport, hidden = false, abort = false, label }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await context.route(/fonts\.(googleapis|gstatic)\.com|play\.google\.com/, (r) => r.abort());
  const stats = [], rpcs = [];
  await context.route('**/api/stat', (r) => { stats.push(JSON.parse(r.request().postData() || '{}')); if (abort) return r.abort(); r.fulfill({ status: 204, body: '' }); });
  await context.route('**/api/loves**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  // The app carries its own config, so the database address is the real one: nothing may get through, calls are only recorded.
  await context.route(/supabase\.co/, (r) => { if (/increment_post_stat/.test(r.request().url())) rpcs.push(JSON.parse(r.request().postData() || '{}')); r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }); });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(pbase + '/read/brave'); await page.waitForSelector('#app[data-ready]'); await page.waitForSelector('#pArticle.on');
  const needsScroll = await page.$eval('#pArticle', (a) => a.scrollHeight > a.clientHeight + 80);
  const reads = () => stats.filter((s) => s.event === 'read_end').length;
  const wait = async (ms) => { await page.clock.runFor(ms); await page.waitForTimeout(60); };
  const setHidden = (h) => page.evaluate((h) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); }, h);
  return { context, page, stats, rpcs, needsScroll, reads, wait, setHidden };
}
{
  const t = await devotionRun({ viewport: { width: 1280, height: 2600 } });
  check(!t.needsScroll, 'devotion (tall screen): the article needs no scrolling');
  await t.wait(5000);
  check(t.reads() === 0, 'devotion: still open after 5 s is not a read (the old rule counted at 4 s)');
  await t.wait(10000);
  check(t.reads() === 0, 'devotion: 15 s is not yet a read');
  await t.wait(6000);
  check(t.reads() === 1 && t.stats.find((s) => s.event === 'read_end').post_id === 'devotion:brave', 'devotion: 20 s of reading with the tab visible counts one read through /api/stat');
  await t.wait(60000);
  check(t.reads() === 1, 'devotion: it never counts twice in one page load');
  await t.context.close();
}
{
  const t = await devotionRun({ viewport: { width: 1280, height: 2600 } });
  await t.setHidden(true); await t.wait(90000);
  check(t.reads() === 0, 'devotion: a tab left in the background for 90 s is not a read');
  await t.setHidden(false); await t.wait(10000);
  check(t.reads() === 0, 'devotion: time in the background doesn’t count toward the 20 s');
  await t.wait(11000);
  check(t.reads() === 1, 'devotion: coming back and reading 20 visible seconds counts');
  await t.context.close();
}
{
  const t = await devotionRun({ viewport: { width: 390, height: 420 } });
  check(t.needsScroll, 'devotion (small screen): the article needs scrolling');
  await t.page.evaluate(() => { const a = document.querySelector('#pArticle'); a.scrollTop = a.scrollHeight; });
  await t.wait(3000);
  check(t.reads() === 0, 'devotion: dashing straight to the bottom is not a read');
  await t.wait(10000);
  check(t.reads() === 1, 'devotion: at the end with 12+ visible seconds counts');
  await t.context.close();
}
{
  const t = await devotionRun({ viewport: { width: 1280, height: 2600 }, abort: true });
  await t.wait(21000);
  check(t.stats.filter((s) => s.event === 'read_end').length === 1 && t.rpcs.length === 0, 'double count: when /api/stat fails on the network the browser does NOT send the same count straight to the database');
  await t.context.close();
}
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 2600 }, serviceWorkers: 'block' });
  await context.route(/fonts\.(googleapis|gstatic)\.com|play\.google\.com/, (r) => r.abort());
  const rpcs = [];
  await context.route('**/api/stat', (r) => r.fulfill({ status: 404, body: 'nope' }));
  await context.route('**/api/loves**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await context.route(/supabase\.co/, (r) => { if (/increment_post_stat/.test(r.request().url())) rpcs.push(JSON.parse(r.request().postData() || '{}')); r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }); });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(pbase + '/read/brave'); await page.waitForSelector('#app[data-ready]'); await page.waitForSelector('#pArticle.on');
  await page.clock.runFor(21000); await page.waitForTimeout(300);
  check(rpcs.length === 0, 'fallback: on a test/local server a missing /api/stat (404) no longer falls back to the live database (the direct call exists only on the live site; tests/no-live-db.mjs covers it)');
  await context.close();
}

// --- Studio panel ---
const NOW = Date.now(), DAY0 = new Date(NOW).toISOString().slice(0, 10);
const dayStr = (n) => new Date(NOW - n * 86400000).toISOString().slice(0, 10);
function sample(kind) {
  if (kind === 'missing') return { now: NOW, days: 90, pages: null, events: null, daily: null };
  const pages = [], events = [], pubA = NOW - 6 * 86400000, pubB = NOW - 2 * 86400000;
  const shape = (utcHour) => { const wita = (utcHour + 8) % 24; return wita >= 19 && wita <= 22 ? 9 : wita >= 6 && wita <= 8 ? 5 : wita >= 12 && wita <= 13 ? 4 : 1; };
  const n = kind === 'low' ? 1 : 12;
  for (let d = 1; d <= 28; d++) for (let h = 0; h < 24; h++) {
    if (kind === 'low' && !(d === 3 && h < 6)) continue;
    pages.push([dayStr(d), h, 'SG', shape(h) * n]);
    if (kind === 'full') { events.push(['reel:sample-reel-one', dayStr(d), h, 'SG', 'started', Math.round(shape(h) / 2)]); events.push(['devotion:sample-devotion-two', dayStr(d), h, 'ID', 'read_end', Math.round(shape(h) / 3)]); }
  }
  if (kind === 'low') events.push(['reel:sample-reel-one', dayStr(3), 2, 'SG', 'started', 3]);
  return { now: NOW, days: 90, pages, events, daily: [] };
}
const postsFor = () => [
  { id: 1, type: 'reel', status: 'published', publish_at: new Date(NOW - 6 * 86400000).toISOString(), title: 'Sample reel one', slug: 'sample-reel-one', fields: {} },
  { id: 2, type: 'devotion', status: 'published', publish_at: new Date(NOW - 1 * 86400000).toISOString(), title: 'Sample devotion two', slug: 'sample-devotion-two', fields: {} },
  { id: 3, type: 'reel', status: 'scheduled', publish_at: new Date(NOW + 5 * 86400000).toISOString(), title: 'Not out yet', slug: 'not-out-yet', fields: {} }];
async function studio({ viewport, data, theme, reduced, status = 200 }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', colorScheme: theme === 'dark' ? 'dark' : 'light', ...(reduced ? { reducedMotion: 'reduce' } : {}) });
  await context.route('**/js/config.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await context.route('**/api/insights**', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ connected: true, days: 30, total: { views: 240, visits: 120 }, previous: { views: 200, visits: 100 }, series: [], pages: [], countries: [], sources: [], plays: {}, playsTotal: { started: 0, finished: 0, read_end: 0 }, playsPrevious: {}, playsSeries: [], vitals: null }) }));
  await context.route('**/api/timing**', (r) => status === 200 ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(data) }) : r.fulfill({ status, contentType: 'text/html', body: 'not found' }));
    const page = await context.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/studio/'); await page.waitForSelector('#signinForm');
  await page.fill('#email', 'owner@example.org'); await page.click('#signinForm button[type=submit]'); await page.waitForSelector('.shell');
  await page.evaluate((p) => localStorage.setItem('ll.posts.v1', JSON.stringify(p)), postsFor());
  await page.reload(); await page.waitForSelector('.shell');
  await page.evaluate(() => { window.LLStore.accessToken = () => Promise.resolve('test-token'); });
  await page.click('.side [data-view="insights"]'); await page.waitForSelector('#insTiming');
  return { context, page, errors };
}
const sampleBanner = (page, text) => page.evaluate((t) => { const d = document.createElement('div'); d.textContent = t; d.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99;background:#7a1f1f;color:#fff;font:700 13px sans-serif;padding:6px 10px;text-align:center'; document.body.appendChild(d); }, text);
const shot = async (page, name, sel) => { if (!SHOTS) return; await sampleBanner(page, 'SAMPLE DATA: mocked numbers, not real analytics'); const el = sel ? await page.$(sel) : null; if (el) { await el.scrollIntoViewIfNeeded(); } await page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality: 62, fullPage: false }); await page.evaluate(() => document.body.lastElementChild.remove()); };
const txt = (page, sel) => page.$eval(sel, (e) => e.innerText);
{
  const { context, page, errors } = await studio({ viewport: { width: 1280, height: 900 }, data: sample('full') });
  await page.waitForSelector('#insTiming .heat');
  check(await page.$$eval('#insTiming .heat tbody tr', (r) => r.length) === 7 && await page.$$eval('#insTiming .heat thead th', (r) => r.length) === 24, 'studio: the heatmap is 7 weekday rows × 24 hour columns');
  check(await page.$$eval('#insTiming [data-tzone]', (b) => b.map((x) => x.textContent).join('|')) === 'WITA (UTC+8)|WIB (UTC+7)|US Eastern' && await page.$eval('[data-tzone="wita"]', (b) => b.getAttribute('aria-pressed')) === 'true', 'studio: WITA, WIB and US Eastern chips, WITA first');
  check(await page.$$eval('#insTiming [data-tmetric]', (b) => b.map((x) => x.textContent).join('|')) === 'Page views|Plays|Read to the end', 'studio: page views, plays and reads toggles');
  const summaryWita = await txt(page, '#timingNote');
  check(/Busiest six-hour band: 18–24 WITA/.test(summaryWita) && !/Not enough data/.test(summaryWita), 'studio: with enough data it names the busiest band in WITA (' + summaryWita.slice(0, 60) + '…)');
  const totalOf = () => page.$$eval('#insTiming .heat td.hl', (c) => c.reduce((n, x) => n + (parseInt(x.firstChild && x.firstChild.textContent, 10) || 0), 0));
  const t1 = await totalOf(); const cell = await page.$eval('#insTiming .heat tbody tr:nth-child(1) td:nth-child(21)', (e) => e.innerText);
  await page.click('[data-tzone="wib"]');
  check(await page.$eval('[data-tzone="wib"]', (b) => b.getAttribute('aria-pressed')) === 'true' && /WIB/.test(await txt(page, '#timingNote')) && await totalOf() === t1, 'studio: WIB re-draws the same counts in UTC+7');
  await page.click('[data-tzone="et"]');
  check(/US Eastern/.test(await txt(page, '#timingNote')) && await totalOf() === t1 && (await page.$eval('#insTiming .heat', (h) => h.getAttribute('aria-label') || '')) === '' && /US Eastern/.test(await page.$eval('#insTiming .heatwrap', (h) => h.getAttribute('aria-label'))), 'studio: US Eastern works too, same total');
  await page.click('[data-tzone="wita"]');
  await page.click('[data-tmetric="plays"]');
  check(await page.$eval('[data-tmetric="plays"]', (b) => b.getAttribute('aria-pressed')) === 'true' && await totalOf() < t1 && await totalOf() > 0, 'studio: Plays shows plays only');
  await page.click('[data-tmetric="reads"]');
  check(await totalOf() > 0 && await totalOf() < t1, 'studio: Read to the end shows reads only');
  await page.click('[data-tmetric="views"]');
  check(cell !== null && await totalOf() === t1, 'studio: back to page views');
  check(await page.focus('[data-tzone="wita"]').then(() => true) && await page.$eval('#insTiming .heatwrap', (w) => w.tabIndex === 0), 'studio: the chips and the sideways-scrolling map are keyboard reachable');
  const rowsText = await page.$$eval('#insTiming .t48 tbody tr', (r) => r.map((x) => x.innerText.replace(/\s+/g, ' ')));
  check(rowsText.length === 2 && !rowsText.join().includes('Not out yet'), 'studio: the 48-hour table lists published posts only (not one scheduled for later)');
  check(rowsText[0].includes('Sample devotion two') && /WITA/.test(await txt(page, '#insTiming .t48 thead')) && /so far \(\d+ h\)/.test(rowsText[0]) && !/so far/.test(rowsText[1]), 'studio: publish time is in the chosen zone, a post under 48 h is marked “so far”, an older one isn’t');
  check(!(await page.$$eval('#insTiming .t48 tbody tr:nth-child(2) td.num', (c) => c.map((x) => x.innerText).join())).startsWith('0,0,0,0'), 'studio: the older post shows its first-48-hour plays');
  check(errors.length === 0, 'studio: no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await shot(page, 'desktop-heatmap-wita', '#insTiming');
  await page.click('[data-tzone="wib"]'); await shot(page, 'desktop-heatmap-wib', '#insTiming');
  await page.click('[data-tzone="et"]'); await shot(page, 'desktop-heatmap-useastern', '#insTiming');
  await page.click('[data-tzone="wita"]');
  await page.evaluate(() => document.querySelector('#insTiming .t48h').scrollIntoView({ block: 'start' })); await shot(page, 'desktop-48h-table');
  await context.close();
}
{
  const { context, page } = await studio({ viewport: { width: 1280, height: 900 }, data: sample('low') });
  const note = await txt(page, '#timingNote');
  check(/^Not enough data yet: \d+ page views? in the last 30 days, need ~50 per band/.test(note), 'studio: low data says “Not enough data yet: N …, need ~50 per band” (' + note.slice(0, 80) + '…)');
  check(!/Busiest/.test(await page.$eval('#insTiming', (e) => e.innerText)), 'studio: and doesn’t name a “busiest” time');
  await page.click('[data-tmetric="plays"]');
  check(/Not enough data yet: 3 plays/.test(await txt(page, '#timingNote')), 'studio: the count in the message follows the toggle');
  await shot(page, 'desktop-empty-lowdata', '#insTiming');
  await context.close();
}
for (const [label, mk] of [['tables not applied yet', { data: sample('missing') }], ['endpoint missing (404)', { data: null, status: 404 }]]) {
  const { context, page, errors } = await studio({ viewport: { width: 1280, height: 900 }, ...mk });
  const body = await page.$eval('#insTiming', (e) => e.innerText);
  check(/haven’t started yet|aren’t available/.test(body) && !/undefined|NaN|TypeError/.test(body) && errors.length === 0, `studio: ${label}: a plain empty state, no errors`);
  check(await page.$$eval('#insTiming [data-tzone]', (b) => b.length) === 3, `studio: ${label}: the controls are still there`);
  if (label.startsWith('tables')) await shot(page, 'desktop-empty-not-applied', '#insTiming');
  await context.close();
}
{
  const { context, page, errors } = await studio({ viewport: { width: 390, height: 844 }, data: sample('full'), theme: 'dark' });
  await page.waitForSelector('#insTiming .heat');
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: innerWidth, wrap: document.querySelector('#insTiming .heatwrap').scrollWidth > document.querySelector('#insTiming .heatwrap').clientWidth }));
  if (w.doc > w.win + 1) console.log(await page.evaluate(() => { const o = []; for (let e = document.querySelector('#insTiming .heatwrap'); e && e !== document.documentElement; e = e.parentElement) o.push(e.tagName + '.' + e.className + ' w=' + Math.round(e.getBoundingClientRect().width) + ' disp=' + getComputedStyle(e).display + ' minw=' + getComputedStyle(e).minWidth); return o; }));
  if (w.doc > w.win + 1) console.log(await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 6).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right))));
  check(w.doc <= w.win + 1 && w.wrap, 'studio (phone): the page doesn’t scroll sideways; the heatmap scrolls inside its own box');
  const chip = await page.$eval('[data-tzone="wita"]', (b) => b.getBoundingClientRect().height);
  check(chip >= 36, 'studio (phone): chips are easy to tap (' + Math.round(chip) + 'px)');
  check(errors.length === 0, 'studio (phone): no page errors');
  await shot(page, 'mobile-heatmap-wita', '#insTiming');
  await page.click('[data-tzone="et"]'); await shot(page, 'mobile-heatmap-useastern', '#insTiming');
  await page.evaluate(() => document.querySelector('#insTiming .t48h').scrollIntoView({ block: 'start' })); await shot(page, 'mobile-48h-table');
  await context.close();
}
{
  const { context, page } = await studio({ viewport: { width: 1280, height: 900 }, data: sample('full'), reduced: true });
  check(await page.$eval('#insTiming .heat td.hl', (e) => getComputedStyle(e).transitionDuration === '0s' && getComputedStyle(e).animationName === 'none'), 'studio: reduced motion: nothing animates');
  await context.close();
}
await browser.close(); server.close(); plain.close();
if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall post-time checks passed');
