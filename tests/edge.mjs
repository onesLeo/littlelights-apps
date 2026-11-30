// Pages Functions test (functions/read/[slug].js, functions/watch/[slug].js via lib/edge.mjs): a post
// published after the last build gets its page and head; prerendered pages and unknown addresses pass
// through untouched (unknown stays a 404). Supabase and Cloudflare are faked. No browser needed.
// Run: npm test
import { readFileSync } from 'node:fs';
import { postPage, sitemap, SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/edge.mjs';

let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }

const config = readFileSync(new URL('../js/config.js', import.meta.url), 'utf8');
check(config.includes(`supabaseUrl: '${SUPABASE_URL}'`) && config.includes(`supabaseAnonKey: '${SUPABASE_ANON_KEY}'`), 'lib/edge.mjs uses the same Supabase project and public key as js/config.js');

const shell = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace('class="p-view v-today on"', 'class="p-view v-today"').replace('class="p-view v-read"', 'class="p-view v-read on"');
const posts = [
  { id: 41, type: 'devotion', status: 'published', publish_at: '2026-10-01T00:00:00Z', title: 'A new devotion', slug: 'a-new-devotion', fields: { teaser: 'Fresh from the Studio.', body: 'Hello **families**.', prayer: 'Amen.' } },
  { id: 43, type: 'reel', status: 'published', publish_at: '2026-10-03T00:00:00Z', title: 'A video with a poster', slug: 'a-video-with-a-poster', media_url: 'https://media.example.com/v2.mp4', fields: { caption: 'Has a poster.', poster: 'https://media.example.com/v2-poster.webp' } },
  { id: 42, type: 'reel', status: 'published', publish_at: '2026-10-02T00:00:00Z', title: 'A new video', slug: 'a-new-video', media_url: 'https://x.supabase.co/v.mp4', fields: { caption: 'A video caption.', minutes: '0:30' } },
];
const asked = [];
const fakeFetch = async (url) => {
  asked.push(url);
  const u = new URL(url), type = (u.searchParams.get('type') || '').replace('eq.', ''), slug = (u.searchParams.get('slug') || '').replace('eq.', '');
  const rows = posts.filter((p) => p.type === type && p.slug === slug);
  return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json' } });
};
const ctx = (path, status = 404) => ({
  request: new Request('https://littlesaltandlight.com' + path),
  params: { slug: path.split('/').pop() },
  next: async () => new Response(status === 404 ? 'not found page' : 'static page', { status, headers: { 'content-type': 'text/html' } }),
  env: { ASSETS: { fetch: async () => new Response(shell, { status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'" } }) } },
});

let res = await postPage(ctx('/read/brave', 200), 'devotion', fakeFetch);
check(res.status === 200 && (await res.text()) === 'static page' && asked.length === 0, 'a prerendered page is served as it is, without asking the database');

res = await postPage(ctx('/read/a-new-devotion'), 'devotion', fakeFetch);
let html = await res.text();
check(res.status === 200 && html.includes('<title>A new devotion · Salt and Light</title>') && html.includes('<link rel="canonical" href="https://littlesaltandlight.com/read/a-new-devotion">'), 'a devotion published after the build gets its page, title and canonical');
check(html.includes('"@type":"Article"') && /id="pArticle"[^>]*>[\s\S]*Hello <b>families<\/b>/.test(html), 'it carries Article JSON-LD and the devotion text');
check(res.headers.get('content-security-policy') === "default-src 'self'", 'it keeps the security headers of the site');
check(asked.every((u) => u.includes('status=in.(published,scheduled)') && u.includes('publish_at=lte.') && !u.includes('author_email')), 'it only asks for live posts, and not for private columns');

res = await postPage(ctx('/watch/a-new-video'), 'reel', fakeFetch);
html = await res.text();
check(res.status === 200 && html.includes('<title>A new video · Watch · Salt and Light</title>') && html.includes('"@type":"VideoObject"'), 'a video published after the build gets its page and VideoObject JSON-LD');

check(/<meta property="og:image" content="https:\/\/littlesaltandlight\.com\/icons\/og-image\.jpg">/.test(html), 'a video without a generated card uses the site share image, not a poster');
check(html.includes('twitter:card" content="summary_large_image"') && !/twitter:player/.test(html), 'a new video uses summary_large_image, not a player card');
check(/property="og:video" content="https:\/\/x\.supabase\.co\/v\.mp4"/.test(html) && html.includes('og:video:type" content="video/mp4"') && html.includes('og:video:width" content="1080"') && html.includes('og:video:height" content="1920"'), 'a new video includes og:video for its mp4');
check(!/rel="preload" as="image" fetchpriority="high"/.test(html), 'a video without a poster has no poster preload');

res = await postPage(ctx('/watch/a-video-with-a-poster'), 'reel', fakeFetch);
html = await res.text();
check(/<meta property="og:image" content="https:\/\/littlesaltandlight\.com\/icons\/og-image\.jpg">/.test(html) && html.includes('twitter:image" content="https://littlesaltandlight.com/icons/og-image.jpg"'), 'a video with only a 9:16 poster (no generated card) falls back to the site share image');
check(html.includes('"thumbnailUrl":"https://media.example.com/v2-poster.webp"'), 'its VideoObject thumbnailUrl is still the poster');
check(html.includes('<link rel="preload" as="image" fetchpriority="high" href="https://media.example.com/v2-poster.webp">'), 'its poster is preloaded first for the on-site player');
check(/property="og:video" content="https:\/\/media\.example\.com\/v2\.mp4"/.test(html) && html.includes('og:video:secure_url'), 'a video with a poster still has og:video for the mp4');

// A generated card in the build's manifest is used when the function can read it from ASSETS.
{
  const card = 'https://littlesaltandlight.com/media/og/watch-a-video-with-a-poster.abc123.jpg';
  const manifest = { default: '/icons/og-image.jpg', cards: { 'watch:a-video-with-a-poster': { path: '/media/og/watch-a-video-with-a-poster.abc123.jpg', width: 1200, height: 630, type: 'image/jpeg', alt: 'A video with a poster' } } };
  const mctx = ctx('/watch/a-video-with-a-poster');
  mctx.env = { ASSETS: { fetch: async (u) => {
    if (new URL(u).pathname === '/media/og/manifest.json') return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
    return new Response(shell, { status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'" } });
  } } };
  res = await postPage(mctx, 'reel', fakeFetch);
  html = await res.text();
  check(html.includes('property="og:image" content="' + card + '"') && html.includes('twitter:image" content="' + card + '"') && html.includes('og:image:width" content="1200"') && html.includes('og:image:height" content="630"'), 'a generated card in the manifest is used as og:image / twitter:image');
}

// /listen/<slug>: a bedtime story that went live after the build (e.g. Elijah at 00:00 SGT, before the 05:00 rebuild).
{
  const listenShell = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace('class="p-view v-today on"', 'class="p-view v-today"').replace('class="p-view v-listen"', 'class="p-view v-listen on"').replace('<div class="p-head glass glass--bar"><h2>Listen</h2>', '<div class="p-head glass glass--bar"><h1>Listen</h1>');
  posts.push({ id: 36, type: 'story', status: 'scheduled', publish_at: '2026-11-03T16:00:00Z', title: 'Elijah and the Still Small Voice', slug: 'elijah-still-small-voice-bedtime-story', media_url: 'https://media.littlesaltandlight.com/audio/elijah-still-small-voice.0d7d251e.mp3?v=2',
    fields: { series: 'Bedtime Bible Stories for Kids', episode: 2, narrator: 'Mr. Ginting', desc: 'A calm bedtime Bible story.', seconds: 257.98, story: 'Para one.\n\nPara two.', prayer: 'Dear God. Amen.', goodnight: 'Night.', verse: 'In peace.', ref: 'Psalm 4:8', translation: 'WEBBE', questions: 'A?\nB?\nC?', timings: 'media/audio/elijah-still-small-voice-timings.json' } });
  const lctx = { ...ctx('/listen/elijah-still-small-voice-bedtime-story'), env: { ASSETS: { fetch: async (u) => { const path = new URL(u).pathname; if (path === '/media/og/manifest.json') return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }); check(path === '/listen', 'the story page is built on the /listen shell'); return new Response(listenShell, { status: 200, headers: { 'content-type': 'text/html' } }); } } } };
  res = await postPage(lctx, 'story', fakeFetch);
  html = await res.text();
  check(res.status === 200 && html.includes('<link rel="canonical" href="https://littlesaltandlight.com/listen/elijah-still-small-voice-bedtime-story">') && /id="pEpisode"[^>]*data-slug="elijah-still-small-voice-bedtime-story"/.test(html) && html.includes('Para two.') && html.includes('data-ra="story-1"'), 'a bedtime story live after the build gets its page, canonical, text and read-along hooks');
  check((html.match(/<h1[\s>]/g) || []).length === 1, 'the story page has exactly one h1');
  check(html.includes('src="/js/analytics.js"') && !/cloudflareinsights/.test(html), 'the function-served story page loads the analytics loader (beacon only added by it, so ?nocount works)');
  check(asked[asked.length - 1].includes('type=eq.story') && asked[asked.length - 1].includes('publish_at=lte.'), 'it only asks for a live story');
  res = await postPage(ctx('/listen/the-smallest-star'), 'story', fakeFetch);
  check(res.status === 404, 'a story that is not live (draft or future: the database returns nothing) stays a 404');
  // Same mapping as the app's js/store.js.
  const vm = await import('node:vm');
  const c = { console, Date, JSON, Math, Promise, document: { currentScript: null }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } }; c.window = c; vm.createContext(c);
  vm.runInContext(readFileSync(new URL('../js/store.js', import.meta.url), 'utf8'), c);
  const { storyFromPost } = await import('../lib/head.mjs');
  const p36 = posts[posts.length - 1];
  check(JSON.stringify(storyFromPost(p36)) === JSON.stringify(c.LLStore.storyFromPost(p36)), 'edge storyFromPost matches js/store.js');

  // A story scheduled at 18:30 SGT (not midnight): the database filter (publish_at <= now) decides, to the minute.
  const p1830 = { ...p36, id: 99, slug: 'evening-story', publish_at: '2026-11-04T10:30:00.000Z' };
  const pgFetch = async (url) => {
    const u = new URL(url), lte = (u.searchParams.get('publish_at') || '').replace('lte.', '');
    const rows = [p1830].filter((p) => 'eq.' + p.slug === u.searchParams.get('slug') && (!lte || Date.parse(p.publish_at) <= Date.parse(lte)));
    return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json' } });
  };
  const RealDate = Date, at = (iso) => { globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [iso])); } static now() { return RealDate.parse(iso); } }; };
  const sctx = () => ({ ...ctx('/listen/evening-story'), env: { ASSETS: { fetch: async () => new Response(listenShell, { status: 200, headers: { 'content-type': 'text/html' } }) } } });
  at('2026-11-04T18:29:00+08:00'); res = await postPage(sctx(), 'story', pgFetch); const before = res.status;
  at('2026-11-04T18:30:00+08:00'); res = await postPage(sctx(), 'story', pgFetch); const onTime = res.status;
  globalThis.Date = RealDate;
  check(before === 404 && onTime === 200, `a story set for 18:30 SGT: 404 at 18:29, live at 18:30 via the function (${before}, ${onTime})`);
}

res = await postPage(ctx('/read/no-such-post'), 'devotion', fakeFetch);
check(res.status === 404 && (await res.text()) === 'not found page', 'an unknown devotion stays a real 404');
res = await postPage(ctx('/read/Bad%20Slug!'), 'devotion', fakeFetch);
check(res.status === 404, 'a malformed address stays a 404 without asking the database');
res = await postPage(ctx('/read/a-new-devotion'), 'devotion', async () => { throw new Error('down'); });
check(res.status === 404, 'if the database is down the visitor gets the normal 404 page, not an error');

// /sitemap.xml: posts published after the build are added (with lastmod), listed ones are not repeated.
{
  const built = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://littlesaltandlight.com/watch</loc>\n    <lastmod>2026-10-24</lastmod>\n  </url>\n  <url>\n    <loc>https://littlesaltandlight.com/read</loc>\n    <lastmod>2026-10-24</lastmod>\n  </url>\n  <url>\n    <loc>https://littlesaltandlight.com/watch/the-whisper</loc>\n    <lastmod>2026-10-18</lastmod>\n  </url>\n</urlset>\n';
  const rows = [{ type: 'reel', title: 'A new video', slug: 'a-new-video', publish_at: '2026-10-26T00:00:00Z', updated_at: '2026-10-27T00:00:00Z' }, { type: 'reel', title: 'The Whisper', slug: 'the-whisper', publish_at: '2026-10-18T00:00:00Z' }, { type: 'devotion', title: 'A new devotion', slug: 'a-new-devotion', publish_at: '2026-10-25T00:00:00Z' }];
  const sctx = { request: new Request('https://littlesaltandlight.com/sitemap.xml'), next: async () => new Response(built, { status: 200, headers: { 'content-type': 'application/xml' } }) };
  let r = await sitemap(sctx, async (url) => { check(/type=in\.\(reel,devotion,story\)/.test(url) && url.includes('publish_at=lte.'), 'the sitemap asks only for live videos, devotions and stories'); return new Response(JSON.stringify(rows)); });
  const x = await r.text();
  check(r.status === 200 && x.includes('<loc>https://littlesaltandlight.com/watch/a-new-video</loc>\n    <lastmod>2026-10-27</lastmod>') && x.includes('<loc>https://littlesaltandlight.com/read/a-new-devotion</loc>'), 'sitemap.xml adds posts published after the build, with lastmod');
  check(x.split('/watch/the-whisper<').length === 2 && x.trim().endsWith('</urlset>'), 'sitemap.xml does not repeat posts the build already listed');
  r = await sitemap(sctx, async () => { throw new Error('down'); });
  check(r.status === 200 && (await r.text()) === built, 'if the database is down the built sitemap is served as it is');
}

console.log(failures ? `\n${failures} edge check(s) failed` : '\nAll edge checks passed');
process.exit(failures ? 1 : 0);
