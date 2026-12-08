// Rebuild the site when a post has gone live since the last build.
//
// Why: visitors see a Studio post the moment its publish time passes (the database allows it, the app loads it, and
// functions/ builds the page on request), but the prerendered page, its share card data and its sitemap entry only
// exist after the next build. A daily rebuild alone leaves a gap of up to a day, and GitHub starts scheduled jobs
// late (hours on some days), so this job runs often and rebuilds only when it has to.
//
// How: the build writes /build-info.json with the time it read the posts (scripts/prerender.mjs). This job reads that file
// from the live site, asks the database (public, read-only, the same request the site makes) whether any post
// became live after that time, and if so calls the Cloudflare Pages deploy hook (repository secret
// CF_PAGES_DEPLOY_HOOK, the same one the daily rebuild uses). Nothing is written to the database.
//
//   node scripts/rebuild-if-needed.mjs            decide and trigger
//   node scripts/rebuild-if-needed.mjs --dry-run  only say what it would do
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/edge.mjs';

export const SITE = 'https://littlesaltandlight.com';
// The database says "live" by its own clock and the build asks by the build machine's clock: a post that went live
// within a few minutes of a build might be missing from it, so those count as "after the build".
const MARGIN_MS = 5 * 60 * 1000;
// With no usable build time (older build, or the build could not read the posts), look at recent posts only, so a
// permanently missing file can't cause a rebuild on every run.
const RECENT_MS = 48 * 3600 * 1000;

async function livePostsSince(sinceMs, nowMs, fetchImpl) {
  const q = 'posts?select=type,slug,publish_at&status=in.(published,scheduled)&publish_at=gt.' + encodeURIComponent(new Date(sinceMs).toISOString()) +
    '&publish_at=lte.' + encodeURIComponent(new Date(nowMs).toISOString()) + '&order=publish_at.asc&limit=20';
  const res = await fetchImpl(SUPABASE_URL + '/rest/v1/' + q, { headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('posts: HTTP ' + res.status);
  return res.json();
}

export async function decide({ fetchImpl = fetch, now = Date.now(), site = SITE } = {}) {
  let builtAt = null, why = '';
  try {
    const res = await fetchImpl(site + '/build-info.json?t=' + now, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000) });
    if (res.ok) { const t = Date.parse((await res.json()).builtAt || ''); if (Number.isFinite(t)) builtAt = t; else why = 'build-info.json has no build time'; }
    else why = 'build-info.json: HTTP ' + res.status;
  } catch (err) { why = 'build-info.json: ' + err.message; }
  const since = builtAt == null ? now - RECENT_MS : builtAt - MARGIN_MS;
  const posts = await livePostsSince(since, now, fetchImpl);
  const list = posts.map((p) => p.type + '/' + p.slug);
  if (!posts.length) return { rebuild: false, reason: builtAt == null ? `${why}; no post went live in the last 48 hours` : `no post went live since the build (${new Date(builtAt).toISOString()})`, posts: list };
  return { rebuild: true, reason: builtAt == null ? `${why}; ${posts.length} post(s) went live in the last 48 hours` : `${posts.length} post(s) went live since the build (${new Date(builtAt).toISOString()})`, posts: list };
}

export async function main(argv = process.argv.slice(2), env = process.env, fetchImpl = fetch, log = console.log) {
  const d = await decide({ fetchImpl });
  log(`rebuild: ${d.rebuild ? 'YES' : 'no'}: ${d.reason}${d.posts.length ? ' [' + d.posts.join(', ') + ']' : ''}`);
  if (!d.rebuild) return d;
  if (argv.includes('--dry-run')) { log('rebuild: dry run, hook not called.'); return d; }
  if (!env.HOOK) { log('::warning::CF_PAGES_DEPLOY_HOOK is not set; skipping the rebuild (see docs/studio.md).'); return d; }
  const res = await fetchImpl(env.HOOK, { method: 'POST' });
  log(`rebuild: deploy hook answered HTTP ${res.status}`);
  if (!res.ok) throw new Error('deploy hook answered HTTP ' + res.status);
  return d;
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error('rebuild: ' + err.message); process.exit(1); });
}
