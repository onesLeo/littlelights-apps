// Launch-day pages: a Studio post is live (visitors can open it) from its publish time, but its prerendered page only
// exists after the next build. This test covers every step of keeping that gap harmless:
//   1. the Pages Functions fallback (functions/listen|watch/[slug].js, lib/edge.mjs) serves each real 24 Nights story,
//      taken from the committed seed files, with audio, printables, read-along and the counter hook, from its publish minute;
//   2. nothing leaks early: a future, draft or unknown post is a 404 (and says why in X-LL-Fallback);
//   3. a slow or failing database does not break a page that is live (one retry), and HEAD works;
//   4. the page the function makes really counts a play in a browser (/api/stat gets story:<slug> started);
//   5. "rebuild when a post goes live" (scripts/rebuild-if-needed.mjs) decides correctly and calls the hook only when it should.
// Supabase and Cloudflare are faked; nothing reaches the live site or database.
// Run: npm test
import '../tests/support/no-live-db.mjs';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { postPage, sitemap } from '../lib/edge.mjs';
import * as listenFn from '../functions/listen/[slug].js';
import * as watchFn from '../functions/watch/[slug].js';
import * as readFn from '../functions/read/[slug].js';
import { decide, main } from '../scripts/rebuild-if-needed.mjs';
import { fetchPublished } from '../scripts/prerender.mjs';

let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }
const root = new URL('..', import.meta.url);

// A build from the built-in content only, so no Night has a prerendered file: every Night must come from the function.
execFileSync(process.execPath, [new URL('../scripts/build-pages.mjs', import.meta.url).pathname], { stdio: 'ignore', env: { ...process.env, PRERENDER_STUDIO: '0' } });
const dist = (f) => readFileSync(new URL('dist/' + f, root));
const info = JSON.parse(dist('build-info.json').toString());
check(info.builtAt === null && info.studio === false && info.pages > 5, 'build-info.json is written; builtAt is null when the Studio posts were not read');

// ---- the real Nights, from the committed seed files ----
const nights = [];
for (const f of ['20261121_24_nights_01_03', '20261122_24_nights_04_06']) {
  const sql = readFileSync(new URL(`supabase/seed/${f}.sql`, root), 'utf8');
  for (const m of sql.matchAll(/select 'story', 'scheduled', '([^']+)', '([^']+)', '([^']+)', false,\s*\$json\$([\s\S]*?)\$json\$::jsonb,\s*'([^']+)'/g)) {
    nights.push({ id: 100 + nights.length, type: 'story', status: 'scheduled', publish_at: new Date(m[1]).toISOString(), title: m[2], slug: m[3], show_on_today: false, fields: JSON.parse(m[4]), media_url: m[5], created_at: '2026-11-21T14:18:00Z', updated_at: '2026-11-21T14:18:00Z' });
  }
}
check(nights.length === 6 && nights.every((n) => n.fields.printables.length === 2), 'six Nights read from the seed files, two printables each');
const teaser = { id: 200, type: 'reel', status: 'scheduled', publish_at: '2026-12-03T07:30:00+08:00', title: 'Have you ever waited for a promise?', slug: 'have-you-ever-waited-for-a-promise', show_on_today: false, media_url: 'https://media.littlesaltandlight.com/reels/have-you-ever-waited-for-a-promise.mp4',
  fields: { series: '24 Nights to Bethlehem', caption: 'Night 1 is waiting.', minutes: '0:31', seconds: 31.4 } };
const draftLate = { ...nights[0], id: 300, slug: 'a-draft-night', status: 'draft', publish_at: '2026-12-01T00:00:00Z' };
const all = [...nights, teaser, draftLate];

// A database that answers like PostgREST for the filters the site uses (type, slug, status in (...), publish_at <= now).
let dbCalls = 0, dbFail = 0;
const db = async (url) => {
  dbCalls++;
  if (dbFail > 0) { dbFail--; return new Response('slow', { status: 503 }); }
  const u = new URL(url), p = u.searchParams;
  const eq = (k) => (p.get(k) || '').replace(/^eq\./, '');
  const statuses = (p.get('status') || '').replace(/^in\.\(|\)$/g, '').split(',').filter(Boolean);
  const lte = (p.get('publish_at') || '').replace(/^lte\./, '');
  const rows = all.filter((x) => (!p.get('type') || x.type === eq('type') || (p.get('type').startsWith('in.') && p.get('type').slice(4, -1).split(',').includes(x.type))) && (!p.get('slug') || x.slug === eq('slug')) && (!statuses.length || statuses.includes(x.status)) && (!lte || Date.parse(x.publish_at) <= Date.parse(lte)));
  return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json' } });
};

const SHELL = { '/listen': 'listen.html', '/watch': 'watch.html', '/read': 'read.html' };
const NOT_FOUND = dist('404.html').toString();
const context = (path, { method = 'GET', built = false } = {}) => ({
  request: new Request('https://littlesaltandlight.com' + path, { method }),
  params: { slug: path.split('/').pop() },
  next: async () => built ? new Response('static page', { status: 200 }) : new Response(NOT_FOUND, { status: 404, headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } }),
  env: { ASSETS: { fetch: async (u) => { const f = SHELL[new URL(u).pathname]; return f ? new Response(dist(f), { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('', { status: 404 }); } } },
});
const RealDate = Date;
const at = (iso) => { globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [iso])); } static now() { return RealDate.parse(iso); } }; };
const real = () => { globalThis.Date = RealDate; };
const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');

// ---- 1 and 2: each Night, one minute before and at its publish time ----
let nightPage = null;
for (const n of nights) {
  const t = RealDate.parse(n.publish_at), path = '/listen/' + n.slug;
  at(new RealDate(t - 60000).toISOString()); let r = await postPage(context(path), 'story', db); const before = r;
  const beforeBody = await before.text();
  at(new RealDate(t).toISOString()); r = await postPage(context(path), 'story', db);
  real();
  const html = await r.text(), text = strip(html);
  check(before.status === 404 && before.headers.get('x-ll-fallback') === 'not-live' && beforeBody === NOT_FOUND, `${n.slug}: one minute before ${n.publish_at} it is a 404 and says "not-live" (nothing leaks early)`);
  const ok = r.status === 200 && r.headers.get('x-ll-page') === 'function' && /<title>[^<]*<\/title>/.test(html) && html.includes(`<link rel="canonical" href="https://littlesaltandlight.com${path}">`) && (html.match(/<h1[\s>]/g) || []).length === 1;
  const ep = html.slice(html.indexOf('id="pEpisode"'));
  const audio = /<audio[^>]*src="([^"]+)"/.exec(ep);
  const first = strip(n.fields.story.split('\n\n')[0]).slice(0, 40), verse = n.fields.verse.slice(0, 30);
  check(ok && text.includes(n.title) && text.includes(first) && text.includes(verse) && text.includes(n.fields.prayer.slice(0, 20)), `${n.slug}: live at its publish time: 200, title, canonical, one h1, story text, verse and prayer`);
  check(!!audio && audio[1] === n.media_url, `${n.slug}: the audio element plays ${n.media_url.split('/').pop()}`);
  check(n.fields.printables.every((p) => html.includes(`href="/dl/${p.file}"`)), `${n.slug}: both printables link through /dl/ (counted per file)`);
  check(new RegExp(`id="pEpisode"[^>]*data-slug="${n.slug}"`).test(html) && html.includes('data-ra="story-1"') && /<script defer src="[^"]*(bundle|app)[^"]*\.js"/.test(html) && /<script defer src="[^"]*analytics[^"]*\.js"/.test(html), `${n.slug}: counter hook in place (data-slug on #pEpisode, audio inside it, read-along, app and analytics scripts)`);
  if (n === nights[0]) nightPage = html;
}

// ---- 2: unpublished or unknown stays a 404 ----
at('2026-12-01T10:59:00Z'); let r = await postPage(context('/listen/' + nights[0].slug), 'story', db); real();
check(r.status === 404, 'Night 1 at 18:59 WITA on launch day is still a 404');
at('2026-12-20T00:00:00Z'); r = await postPage(context('/listen/a-draft-night'), 'story', db); real();
check(r.status === 404 && r.headers.get('x-ll-fallback') === 'not-live', 'a draft is a 404 even with a past publish time');
at('2026-12-20T00:00:00Z'); r = await postPage(context('/listen/the-future-night-7'), 'story', db); real();
check(r.status === 404 && r.headers.get('x-ll-fallback') === 'not-live', 'an unknown story is a 404');
at('2026-12-20T00:00:00Z'); r = await postPage(context('/listen/' + nights[0].slug), 'reel', db); real();
check(r.status === 404, 'a story is not served as a /watch page (type must match)');
r = await postPage(context('/listen/Bad%20Slug!'), 'story', db);
check(r.status === 404 && r.headers.get('x-ll-fallback') === 'bad-address', 'a malformed address is a 404 without asking the database');
const callsBefore = dbCalls; r = await postPage(context('/listen/' + nights[0].slug, { built: true }), 'story', db);
check(r.status === 200 && (await r.text()) === 'static page' && dbCalls === callsBefore, 'a prerendered page is served as it is, without asking the database');
{
  at('2026-12-01T11:00:00Z');
  const sm = await sitemap({ request: new Request('https://littlesaltandlight.com/sitemap.xml'), next: async () => new Response('<urlset>\n  <url>\n    <loc>https://littlesaltandlight.com/listen</loc>\n  </url>\n</urlset>', { status: 200 }) }, db);
  real();
  const xml = await sm.text();
  check(xml.includes('/listen/a-promise-of-a-baby-bedtime-story<') && !xml.includes('god-with-us-bedtime-story') && !xml.includes('a-draft-night'), 'the sitemap lists Night 1 at 19:00 WITA, and not Night 2, a draft or anything else not live');
}

// ---- watch (the teaser reel) ----
at('2026-12-03T07:29:00+08:00'); r = await postPage(context('/watch/' + teaser.slug), 'reel', db);
check(r.status === 404, 'the teaser reel at 07:29 WITA is a 404');
at('2026-12-03T07:30:00+08:00'); r = await postPage(context('/watch/' + teaser.slug), 'reel', db); real();
{
  const html = await r.text();
  check(r.status === 200 && html.includes('<link rel="canonical" href="https://littlesaltandlight.com/watch/have-you-ever-waited-for-a-promise">') && html.includes('Have you ever waited for a promise?') && html.includes('property="og:video"') && html.includes('reels/have-you-ever-waited-for-a-promise.mp4'), 'the teaser reel is live at 07:30 WITA: 200, title, canonical and the video address for link previews');
}

// ---- 3: a slow or failing database ----
at('2026-12-02T00:00:00Z'); dbFail = 1; r = await postPage(context('/listen/' + nights[0].slug), 'story', db);
check(r.status === 200 && dbFail === 0, 'one failed answer from the database is retried: the page still opens');
dbFail = 5; r = await postPage(context('/listen/' + nights[0].slug), 'story', db); dbFail = 0;
check(r.status === 404 && /^error: HTTP 503/.test(r.headers.get('x-ll-fallback') || ''), 'if the database keeps failing the visitor gets the normal 404 and X-LL-Fallback says "error: HTTP 503"');
r = await postPage(context('/listen/' + nights[0].slug, { method: 'HEAD' }), 'story', db); real();
check(r.status === 200, 'a HEAD request (link checkers, some crawlers) is answered like GET');
check([listenFn, watchFn, readFn].every((m) => typeof m.onRequestGet === 'function' && m.onRequestHead === m.onRequestGet), 'the /listen, /watch and /read functions answer HEAD as well as GET (on Cloudflare a function with only onRequestGet is skipped for HEAD, so a link checker got a 404 for a live, unbuilt page)');
r = await postPage(context('/listen/' + nights[0].slug, { method: 'POST' }), 'story', db);
check(r.status === 404 && dbCalls > 0, 'other methods are passed through');

// ---- 4: the page the function makes counts a play in a browser ----
{
  const server = await serve(0, { root: 'dist', headers: true });
  const base = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const hits = [];
  await ctx.route('**/api/stat', (rt) => { hits.push(rt.request().postData()); rt.fulfill({ status: 204, body: '' }); });
  await ctx.route('**/rest/v1/posts?**', (rt) => rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([nights[0]]) }));
  await ctx.route('**/rest/v1/site_settings?**', (rt) => rt.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route(base + '/listen/' + nights[0].slug, (rt) => rt.fulfill({ status: 200, contentType: 'text/html', body: nightPage }));
  await page.goto(base + '/listen/' + nights[0].slug);
  await page.waitForSelector('#app[data-ready]', { state: 'attached' });
  await page.waitForFunction(() => { const a = document.querySelector('#pEpisode audio'); return a && a.getAttribute('data-ll-count'); }, null, { timeout: 15000 }).catch(() => {});
  const bound = await page.evaluate(() => { const a = document.querySelector('#pEpisode audio'); return a && a.getAttribute('data-ll-count'); });
  await page.evaluate(() => document.querySelector('#pEpisode audio').dispatchEvent(new Event('play')));
  await page.waitForTimeout(300);
  check(bound === nights[0].slug && hits.length === 1 && JSON.parse(hits[0]).post_id === 'story:' + nights[0].slug && JSON.parse(hits[0]).event === 'started', 'in a browser, playing the function-made Night 1 page counts story:a-promise-of-a-baby-bedtime-story "started" once');
  check(errors.length === 0, `no page errors (${errors.join('; ')})`);
  await browser.close(); server.close();
}

// ---- 5: rebuild only when a post went live since the build ----
{
  const NOW = RealDate.parse('2026-12-09T11:20:00Z'), builtAt = '2026-12-09T10:10:00.000Z';
  let hook = 0;
  const world = ({ marker = { builtAt }, markerStatus = 200, posts = [] }) => async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/build-info.json')) return markerStatus === 200 ? new Response(JSON.stringify(marker)) : new Response('', { status: markerStatus });
    if (u.includes('/rest/v1/posts')) { const q = new URL(u).searchParams; const gt = Date.parse((q.get('publish_at') || '').replace('gt.', '')); return new Response(JSON.stringify(posts.filter((p) => Date.parse(p.publish_at) > gt))); }
    if (u === 'https://hook.example/deploy') { hook++; return new Response('{}', { status: 200 }); }
    throw new Error('unexpected ' + u);
  };
  const live = { type: 'story', slug: 'night-7', publish_at: '2026-12-09T11:00:00Z' };
  let d = await decide({ fetchImpl: world({ posts: [live] }), now: NOW });
  check(d.rebuild && d.posts[0] === 'story/night-7', 'a post that went live after the build (11:00 UTC vs a 10:10 build) triggers a rebuild');
  d = await decide({ fetchImpl: world({ posts: [{ ...live, publish_at: '2026-12-09T09:00:00Z' }] }), now: NOW });
  check(!d.rebuild, 'a post that was already live at build time does not');
  d = await decide({ fetchImpl: world({ posts: [{ ...live, publish_at: '2026-12-09T10:07:00Z' }] }), now: NOW });
  check(d.rebuild, 'a post that went live 3 minutes before the build read its posts is rebuilt too (clock safety margin)');
  d = await decide({ fetchImpl: world({ posts: [] }), now: NOW });
  check(!d.rebuild && /no post went live since the build/.test(d.reason), 'nothing new: no rebuild');
  d = await decide({ fetchImpl: world({ markerStatus: 404, posts: [live] }), now: NOW });
  check(d.rebuild && /HTTP 404/.test(d.reason), 'no build-info.json yet (an older build) and a post live in the last 48 hours: rebuild');
  d = await decide({ fetchImpl: world({ markerStatus: 404, posts: [{ ...live, publish_at: '2026-12-01T00:00:00Z' }] }), now: NOW });
  check(!d.rebuild, 'no build-info.json and nothing recent: no rebuild, so a missing file can never cause a rebuild loop');
  d = await decide({ fetchImpl: world({ marker: { builtAt: null }, posts: [live] }), now: NOW });
  check(d.rebuild, 'a build that could not read the posts (builtAt null) is redone when a recent post is live');
  const logs = [], log = (s) => logs.push(s);
  const was = hook;
  await main(['--dry-run'], { HOOK: 'https://hook.example/deploy' }, world({ posts: [live] }), log);
  check(hook === was, 'a dry run never calls the deploy hook');
  await main([], {}, world({ posts: [live] }), log);
  check(hook === was && logs.some((l) => /CF_PAGES_DEPLOY_HOOK is not set/.test(l)), 'without the CF_PAGES_DEPLOY_HOOK secret it warns and does nothing');
  await main([], { HOOK: 'https://hook.example/deploy' }, world({ posts: [] }), log);
  check(hook === was, 'nothing to rebuild: the hook is not called');
  await main([], { HOOK: 'https://hook.example/deploy' }, world({ posts: [live] }), log);
  check(hook === was + 1, 'a post went live: the deploy hook is called once');
  const workflow = readFileSync(new URL('.github/workflows/rebuild-when-live.yml', root), 'utf8'), daily = readFileSync(new URL('.github/workflows/daily-rebuild.yml', root), 'utf8');
  check(/cron: '7,22,37,52 \* \* \* \*'/.test(workflow) && /CF_PAGES_DEPLOY_HOOK/.test(workflow) && !/secrets\.(?!CF_PAGES_DEPLOY_HOOK)/.test(workflow), 'the job runs every 15 minutes and uses only the existing CF_PAGES_DEPLOY_HOOK secret');
  check(/cron: '0 21 \* \* \*'/.test(daily), 'the daily 05:00 SGT rebuild is still there as the backstop');
  // fetchPublished reports when it read the posts
  const f = await fetchPublished({ supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'k' }, async () => new Response('[]'));
  check(f.ok && Number.isFinite(RealDate.parse(f.at)), 'the build records when it read the posts (builtAt)');
}

if (failures) { console.error(`\n${failures} launch-day check(s) failed`); process.exit(1); }
console.log('\nlaunch-day pages: all checks passed');
