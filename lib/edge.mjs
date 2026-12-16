// Pages Functions helper: an address like /read/<slug> for a post published in the Studio after the
// last build has no file yet. Look it up (public, read-only request with the anon key, like the app)
// and answer with the page and its own <head>; anything else stays a real 404.
import { SEO, renderPage, devotionFromPost, reelFromPost, audioFromPost, playerPoster, storyFromPost } from './head.mjs';
import { applyShareImage, loadManifestFromAssets } from './share-image.mjs';

// Must match js/config.js (tests/edge.mjs checks it). The anon key is public by design.
export const SUPABASE_URL = 'https://svlvlmyugyadmehjwudm.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_PpHntUeaf4RbeeYWStKpVw_RlYdUQFV';
const COLUMNS = 'id,type,status,publish_at,title,slug,show_on_today,fields,media_url,created_at,updated_at';

// One read of the public posts. A short wait and one more try, because a single slow or dropped answer from the
// database must not turn a live page into a 404 for the visitor who happens to be the first one asking.
async function rest(query, fetchImpl) {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(SUPABASE_URL + '/rest/v1/' + query, { headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY }, signal: AbortSignal.timeout(4000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (err) { last = err; }
  }
  throw last;
}

// Why a page was not served by the function, as a header on the plain 404 (never any visitor data). It makes
// "404 because the post is not live yet" and "404 because something failed" tell apart in a health check.
const why = (fallback, reason) => {
  const headers = new Headers(fallback.headers);
  headers.set('X-LL-Fallback', String(reason).replace(/[^\x20-\x7e]/g, '').slice(0, 80));
  return new Response(fallback.body, { status: fallback.status, statusText: fallback.statusText, headers });
};

// kind: 'devotion' (/read/<slug>), 'reel' (/watch/<slug>) or 'story' (/listen/<slug>, bedtime stories).
export async function postPage(context, kind, fetchImpl = fetch) {
  const fallback = await context.next();
  if (fallback.status !== 404 || (context.request.method !== 'GET' && context.request.method !== 'HEAD')) return fallback;
  try {
    const slug = String(context.params.slug || '');
    if (!/^[a-z0-9-]{1,80}$/.test(slug)) return why(fallback, 'bad-address');
    const live = '&status=in.(published,scheduled)&publish_at=lte.' + encodeURIComponent(new Date().toISOString());
    const rows = await rest(`posts?select=${COLUMNS}&type=eq.${kind}&slug=eq.${slug}${live}&limit=1`, fetchImpl);
    if (!rows.length) return why(fallback, 'not-live');
    const p = rows[0];
    let page;
    if (kind === 'devotion') {
      const audioId = (p.fields || {}).audioId;
      const audio = audioId != null ? (await rest(`posts?select=${COLUMNS}&type=eq.audio&id=eq.${encodeURIComponent(audioId)}${live}&limit=1`, fetchImpl))[0] : null;
      const item = devotionFromPost(p, audio ? audioFromPost(audio) : null);
      page = { tab: 'read', kind: 'devotion', item, meta: SEO.meta('devotion', item) };
    } else if (kind === 'story') {
      const item = storyFromPost(p);
      page = { tab: 'listen', kind: 'story', item, meta: SEO.meta('story', item) };
    } else {
      const item = reelFromPost(p);
      page = { tab: 'watch', kind: 'reel', item, meta: SEO.meta('reel', item), ...playerPoster(item) };
    }
    const manifest = await loadManifestFromAssets(context);
    applyShareImage(page, manifest);
    if (kind === 'reel' && page.item && page.item.src) { page.videoWidth = 1080; page.videoHeight = 1920; }
    const shell = await context.env.ASSETS.fetch(new URL(kind === 'devotion' ? '/read' : kind === 'story' ? '/listen' : '/watch', context.request.url));
    if (!shell.ok) return why(fallback, 'no-shell-' + shell.status);
    let tpl = await shell.text();
    // The /listen page's own <h1> becomes an h2 again: the story title is the page's only h1.
    if (kind === 'story') tpl = tpl.replace('<div class="p-head glass glass--bar"><h1>Listen</h1>', '<div class="p-head glass glass--bar"><h2>Listen</h2>');
    const headers = new Headers(shell.headers);
    headers.delete('content-length'); headers.delete('etag');
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    headers.set('X-LL-Page', 'function');
    return new Response(renderPage(tpl, page), { status: 200, headers });
  } catch (err) {
    return why(fallback, 'error: ' + (err && err.message ? err.message : err));
  }
}

// /sitemap.xml: the file written at build time (scripts/prerender.mjs), plus any video, devotion or bedtime story
// published in the Studio since then, so new posts reach search engines without waiting for a build.
// Only sections the built sitemap lists (/watch, /read, /listen) get posts added. If the database can't be
// reached the built file is served as it is.
export async function sitemap(context, fetchImpl = fetch) {
  const built = await context.next();
  if (!built.ok || context.request.method !== 'GET') return built;
  const xml = await built.text();
  const headers = new Headers(built.headers);
  headers.delete('content-length'); headers.delete('etag');
  headers.set('Content-Type', 'application/xml; charset=utf-8');
  headers.set('Cache-Control', 'public, max-age=3600');
  try {
    const listed = new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
    const live = 'status=in.(published,scheduled)&publish_at=lte.' + encodeURIComponent(new Date().toISOString());
    const rows = await rest(`posts?select=type,title,slug,publish_at,updated_at&type=in.(reel,devotion,story)&${live}&order=publish_at.desc&limit=500`, fetchImpl);
    const extra = [];
    for (const p of rows) {
      const slug = p.type === 'reel' ? SEO.reelSlug(p) : p.slug;
      if (!slug || !/^[a-z0-9-]{1,80}$/.test(slug)) continue;
      const section = p.type === 'reel' ? 'watch' : p.type === 'story' ? 'listen' : 'read';
      const loc = SEO.SITE + SEO.path(section, slug);
      if (listed.has(loc) || !listed.has(SEO.SITE + '/' + section)) continue;
      listed.add(loc);
      const t = Math.max(Date.parse(p.publish_at || '') || 0, Date.parse(p.updated_at || '') || 0);
      extra.push(`  <url>\n    <loc>${loc}</loc>\n    <lastmod>${new Date(t || Date.now()).toISOString().slice(0, 10)}</lastmod>\n  </url>`);
    }
    const out = extra.length ? xml.replace('</urlset>', extra.join('\n') + '\n</urlset>') : xml;
    return new Response(out, { status: 200, headers });
  } catch (err) {
    return new Response(xml, { status: 200, headers });
  }
}
