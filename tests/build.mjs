// Build test: the packaged site (dist/, made by scripts/build-pages.mjs) contains every file the
// app and the Studio load, and nothing private. No browser needed.
// Run: npm test
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
let failures = 0;
function check(ok, label) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) failures++;
}

execFileSync(process.execPath, [join(root, 'scripts', 'build-pages.mjs')], { stdio: 'inherit', env: { ...process.env, PRERENDER_STUDIO: '0' } });

// Everything the offline service worker caches on install; one missing file stops it installing.
const shell = readFileSync(join(root, 'sw.js'), 'utf8').match(/const SHELL = \[([\s\S]*?)\];/)[1]
  .match(/'[^']+'/g).map((s) => s.slice(1, -1)).filter((f) => f !== './');
const missingShell = shell.filter((f) => !existsSync(join(dist, f)));
check(missingShell.length === 0, `offline list: all ${shell.length} cached files are in the build ${missingShell.join(', ')}`);

// Every local file a page or stylesheet points at.
function refs(file) {
  const text = readFileSync(join(dist, file), 'utf8');
  const found = [...text.matchAll(/(?:src|href)="([^"#?]+)"|url\((['"]?)([^'")]+)\2\)/g)].map((m) => m[1] || m[3]);
  return found.filter((u) => !/^(https?:|data:|mailto:|#|\/\/)/.test(u)).map((u) => join(dirname(file), u));
}
for (const page of ['index.html', 'studio/index.html', 'fonts/fonts.css', 'css/app.css', 'studio/studio.css']) {
  // In-app addresses (/watch) are pages the build writes as watch.html.
  const missing = refs(page).filter((f) => !existsSync(join(dist, f)) && !existsSync(join(dist, f + '.html')));
  check(missing.length === 0, `${page}: every linked file is in the build ${missing.join(', ')}`);
}

check(existsSync(join(dist, 'studio', 'index.html')), 'the Studio is included');
const redirects = existsSync(join(dist, '_redirects')) ? readFileSync(join(dist, '_redirects'), 'utf8') : '';
check(/^\/join\s+https:\/\/\S+\s+302$/m.test(redirects), '_redirects is published and /join is a temporary (302) redirect');
for (const file of ['404.html', '_headers', 'robots.txt', 'sitemap.xml', 'favicon.ico', 'icons/apple-touch-icon.png', 'icons/og-image.jpg', 'css/404.css']) {
  check(existsSync(join(dist, file)), `${file} is in the build`);
}
const missing404 = refs('404.html').filter((f) => !existsSync(join(dist, f)) && !existsSync(join(dist, f + '.html')));
check(missing404.length === 0, `404.html: every linked file is in the build ${missing404.join(', ')}`);
check(/Disallow: \/studio\//.test(readFileSync(join(dist, 'robots.txt'), 'utf8')) && /Sitemap: https:\/\/littlesaltandlight\.com\/sitemap\.xml/.test(readFileSync(join(dist, 'robots.txt'), 'utf8')),
  'robots.txt keeps the Studio out of search and points at the sitemap');

// Security headers: the policy must allow the database named in js/config.js.
const headers = readFileSync(join(dist, '_headers'), 'utf8');
const csp = (headers.match(/^\s+Content-Security-Policy: (.+)$/m) || [])[1] || '';
const supabaseUrl = (readFileSync(join(root, 'js', 'config.js'), 'utf8').match(/supabaseUrl:\s*'([^']*)'/) || [])[1];
const directive = (name) => (csp.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name) || []).slice(1);
check(!supabaseUrl || ['connect-src', 'img-src', 'media-src'].every((d) => directive(d).includes(supabaseUrl)), `_headers: the policy allows ${supabaseUrl} for data and media`);
check(directive('img-src').includes('https://media.littlesaltandlight.com'), '_headers: video posters may load from the media host (R2) as images');
check(directive('script-src').join(' ') === "'self' https://static.cloudflareinsights.com" && directive('default-src').join(' ') === "'self'", '_headers: scripts only from this site and the Cloudflare Web Analytics beacon, no inline scripts');
check(directive('connect-src').includes('https://cloudflareinsights.com'), '_headers: the analytics beacon may report to cloudflareinsights.com');
check(directive('frame-ancestors').join(' ') === "'none'", '_headers: the site cannot be framed');
for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options: nosniff', 'Referrer-Policy: strict-origin-when-cross-origin', 'Permissions-Policy', 'X-Frame-Options: DENY', 'Cross-Origin-Opener-Policy: same-origin', '! Access-Control-Allow-Origin']) {
  check(headers.includes(h), `_headers: ${h}`);
}
// No inline <script> or <style> blocks (the policy would block them), except the one critical-CSS block on
// the public pages, which the policy allows by its hash (checked below).
for (const page of ['index.html', '404.html', 'studio/index.html']) {
  const html = readFileSync(join(dist, page), 'utf8');
  // JSON-LD (type="application/ld+json") is data, not a script, so the policy doesn't apply to it.
  check(!/<script(?![^>]*\ssrc=)(?![^>]*type="application\/ld\+json")[^>]*>/i.test(html) && !/<style[\s>]/i.test(html.replace(/<style>[\s\S]*?<\/style>/, '')) && !/\son[a-z]+="/i.test(html), `${page}: no inline scripts, style blocks or event handlers`);
}
// Nothing is loaded from Google Fonts or other font services.
for (const page of ['index.html', '404.html', 'studio/index.html', 'sw.js', 'css/app.css', 'studio/studio.css']) {
  check(!/fonts\.(googleapis|gstatic)\.com/.test(readFileSync(join(dist, page), 'utf8')), `${page}: no Google Fonts`);
}
for (const hidden of ['docs', 'supabase', 'tests', 'scripts', 'package.json', 'node_modules', '.github', 'legal']) {
  check(!existsSync(join(dist, hidden)), `${hidden} is not published`);
}

// ---------- one page per address (scripts/prerender.mjs) ----------
const page = (f) => readFileSync(join(dist, f), 'utf8');
const head = (html) => {
  const get = (re) => (html.match(re) || [])[1];
  let ld = null; try { ld = JSON.parse(get(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)); } catch { ld = null; }
  return { title: get(/<title>([^<]*)<\/title>/), desc: get(/<meta name="description" content="([^"]*)"/), canonical: get(/<link rel="canonical" href="([^"]*)"/),
    ogUrl: get(/<meta property="og:url" content="([^"]*)"/), ogImage: get(/<meta property="og:image" content="([^"]*)"/), ogType: get(/<meta property="og:type" content="([^"]*)"/),
    card: get(/<meta name="twitter:card" content="([^"]*)"/), robots: get(/<meta name="robots" content="([^"]*)"/), ld, types: ld ? ld['@graph'].map((g) => g['@type']) : [] };
};
const routes = { 'index.html': '/', 'watch.html': '/watch', 'listen.html': '/listen', 'read.html': '/read', 'play.html': '/play', 'verses.html': '/verses', 'read/brave.html': '/read/brave', 'watch/the-whisper.html': '/watch/the-whisper' };
const titles = new Set();
for (const [file, path] of Object.entries(routes)) {
  check(existsSync(join(dist, file)), `${path}: has its own page (${file})`);
  if (!existsSync(join(dist, file))) continue;
  const h = head(page(file));
  titles.add(h.title);
  check(h.canonical === 'https://littlesaltandlight.com' + path && h.ogUrl === h.canonical, `${path}: canonical and og:url point at ${path}`);
  check(!!h.title && h.title.includes('Salt and Light') && h.title.length <= 75 && !!h.desc && h.desc.length >= 50 && h.desc.length <= 160, `${path}: title (${h.title && h.title.length} chars) and description (${h.desc && h.desc.length} chars)`);
  const html = page(file);
  check(h.card === 'summary_large_image' && !!h.ogType, `${path}: twitter:card is summary_large_image`);
  check(/^https:\/\/littlesaltandlight\.com\/(icons\/og-image\.jpg|media\/og\/[A-Za-z0-9._-]+\.jpe?g)$/.test(h.ogImage), `${path}: og:image is the site jpeg or a generated 1200x630 card (${h.ogImage})`);
  check(!/twitter:player/.test(html), `${path}: no twitter:player`);
  check(h.types.includes('WebSite') && h.types.includes('Organization'), `${path}: JSON-LD has WebSite and Organization`);
  const tab = path === '/' ? 'today' : path.split('/')[1];
  check(new RegExp(`class="p-view v-${tab}(?: p-one-ep)? on"`).test(html) && (html.match(/class="p-view [^"]* on"/g) || []).length === 1, `${path}: the ${tab} screen is the one shown before scripts run`);
}
check(titles.size === Object.keys(routes).length, 'every page has its own title');
check(head(page('read/brave.html')).types.includes('Article') && /<article class="p-over p-article on" id="pArticle"[^>]*>[\s\S]*?<h1>You don’t have to feel brave to be brave<\/h1>[\s\S]*?valley of Elah/.test(page('read/brave.html')), '/read/brave: Article JSON-LD and the devotion text are in the HTML');
check(head(page('watch/the-whisper.html')).types.includes('VideoObject') && head(page('watch/the-whisper.html')).ld['@graph'].find((g) => g['@type'] === 'VideoObject').thumbnailUrl.endsWith('.jpg'), '/watch/the-whisper: VideoObject JSON-LD with a thumbnail');
check(head(page('listen.html')).types.includes('PodcastEpisode'), '/listen: PodcastEpisode JSON-LD');
check(head(page('verses.html')).robots === 'noindex', '/verses: "coming soon", so kept out of search');
check(!head(page('watch.html')).robots && !head(page('index.html')).robots, 'live screens are indexable');
const sitemap = page('sitemap.xml');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
check(['/', '/watch', '/listen', '/read', '/play', '/read/brave', '/read/heart', '/read/keep-building', '/watch/the-whisper', '/watch/the-last-straw', '/watch/first-day-jitters', '/watch/the-broken-crayon'].every((p) => locs.includes('https://littlesaltandlight.com' + p)), `sitemap.xml lists every screen and post (${locs.length} addresses)`);
check(!locs.some((l) => /\/(verses|studio|today)/.test(l)), 'sitemap.xml leaves out the Studio, /today (same as /) and coming-soon screens');
{
  const urls = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
  check(urls.length > 0 && urls.every((u) => /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(u)), `sitemap.xml gives every address a lastmod (${urls.length})`);
  check(/<loc>https:\/\/littlesaltandlight\.com\/watch\/the-broken-crayon<\/loc>\s*<lastmod>2026-10-24<\/lastmod>/.test(sitemap), 'a video\'s lastmod is its post date');
  check(existsSync(join(root, 'functions', 'sitemap.xml.js')), 'functions/sitemap.xml.js adds posts published after the build to the sitemap');
}
// One <h1> per address: the post's title on a post page, the screen's title on a screen, the headline on Today.
for (const [file, h1] of [['index.html', 'Today, together.'], ['watch.html', 'Watch'], ['listen.html', 'Listen'], ['read.html', 'Read'], ['play.html', 'Play'], ['read/brave.html', 'You don’t have to feel brave to be brave'], ['watch/the-broken-crayon.html', 'The Broken Crayon'], ['watch/the-whisper.html', 'The Whisper']]) {
  const all = [...page(file).matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => m[1]);
  check(all.length === 1 && all[0] === h1, `${file}: exactly one h1 (${all.join(' | ')})`);
}
{
  const v = head(page('watch/the-broken-crayon.html')).ld['@graph'].find((g) => g['@type'] === 'VideoObject');
  check(['name', 'description', 'thumbnailUrl', 'uploadDate'].every((k) => v[k]) && /^PT\d+M\d+S$/.test(v.duration) && (v.contentUrl || v.embedUrl), '/watch/the-broken-crayon: VideoObject has name, description, thumbnail, upload date, ISO duration and the video');
  const html = page('watch/the-broken-crayon.html');
  check(/<link rel="preload" as="image" fetchpriority="high" href="\/media\/reels\/the-broken-crayon-poster\.webp">/.test(html) && existsSync(join(dist, 'media', 'reels', 'the-broken-crayon-poster.webp')), '/watch/the-broken-crayon: the player poster (WebP) is preloaded first');
  check(/class="p-wtop"[\s\S]*?class="p-whero p-skel"/.test(page('watch.html')), '/watch: placeholders hold the gallery\'s title, sort bar and featured video boxes (no layout shift)');
}
check(!existsSync(join(dist, 'read', 'nope.html')) && !existsSync(join(dist, 'index', 'html')), 'no catch-all page: unknown addresses stay a 404');
check(existsSync(join(root, 'functions', 'read', '[slug].js')) && existsSync(join(root, 'functions', 'watch', '[slug].js')), 'Pages Functions cover posts published after the build (/read/<slug>, /watch/<slug>)');

// Performance: fingerprinted assets are what the pages load, cached for a year; pages and sw.js are not.
{
  const { readFile: rf, readdir: rd } = await import('node:fs/promises');
  const assets = await rd(join(dist, 'assets'));
  const page = await rf(join(dist, 'watch.html'), 'utf8');
  const hashed = assets.every((f) => /\.[0-9a-f]{10}\.(js|css)$/.test(f));
  // The app's scripts are one deferred bundle.
  const used = ['app', 'analytics', 'bundle'].every((n) => new RegExp(`/assets/${n}\\.[0-9a-f]{10}\\.(js|css)`).test(page)) &&
    /<script defer src="\/assets\/bundle\.[0-9a-f]{10}\.js"><\/script>/.test(page) &&
    !/\/(js|assets)\/(config|store|content|seo|reel-text)\b/.test(page);
  const headers = await rf(join(dist, '_headers'), 'utf8');
  check(hashed && used && !/"\/js\/app\.js"/.test(page), 'build: public pages load fingerprinted /assets/ files');
  const appJs = assets.find((f) => /^bundle\.[0-9a-f]{10}\.js$/.test(f)), appCss = assets.find((f) => /^app\.[0-9a-f]{10}\.css$/.test(f));
  const [js, css] = [await rf(join(dist, 'assets', appJs), 'utf8'), await rf(join(dist, 'assets', appCss), 'utf8')];
  const sources = (await Promise.all(['config', 'store', 'content', 'seo', 'reel-text', 'app'].map((n) => rf(join(root, 'js', n + '.js'), 'utf8')))).join('\n');
  check(js.length < sources.length * 0.8 && css.length < (await rf(join(root, 'css', 'app.css'), 'utf8')).length * 0.9 && !/\n\s*\/\/ /.test(js), 'build: the fingerprinted CSS and scripts are minified');
  check(/\/media\/\*\s+Cache-Control: public, max-age=\d+, stale-while-revalidate=\d+/.test(headers) && !/\/media\/\*\s+Cache-Control:[^\n]*immutable/.test(headers), 'build: media (not renamed on change) is cached but not immutable');
  check(/\/assets\/\*\s+Cache-Control: public, max-age=31536000, immutable/.test(headers) && !/^\/\*\n(?:\s+.*\n)*?\s+Cache-Control/m.test(headers), 'build: /assets/ is cached for a year, pages are not');
  const sw = await rf(join(dist, 'sw.js'), 'utf8');
  check(assets.every((f) => f.endsWith('.map') || sw.includes(f)), 'build: sw.js lists the fingerprinted files (so a change updates the service worker)');
}

// Critical CSS: inlined on every public page, allowed by its hash in the policy, and current.
{
  const { createHash } = await import('node:crypto');
  const { sourceHash } = await import('../scripts/critical-css.mjs');
  const headers = readFileSync(join(dist, '_headers'), 'utf8');
  const pages = ['index.html', 'watch.html', 'read/brave.html', 'listen.html', 'play.html'];
  const okPages = pages.every((f) => {
    const html = readFileSync(join(dist, f), 'utf8');
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
    return styles.length === 1 && headers.includes(`'sha256-${createHash('sha256').update(styles[0]).digest('base64')}'`) && /media="print" data-late/.test(html) && /<noscript><link rel="stylesheet" href="\/assets\/app\./.test(html);
  });
  check(okPages, 'build: each page inlines the critical CSS, its hash is in the policy, the full stylesheet follows');
  const crit = readFileSync(join(root, 'css', 'critical.css'), 'utf8');
  check(crit.includes(`(${sourceHash()})`), 'css/critical.css matches css/app.css (run npm run critical after changing app.css)');
}

// Share-preview cards: 1200x630 JPEGs under the WhatsApp 600 KB cap, og:video on watch pages, no player card.
{
  const { existsSync, readFileSync, readdirSync, statSync } = await import('node:fs');
  const { jpegDimensions } = await import('../lib/share-image.mjs');
  check(existsSync(join(root, 'media/og/manifest.json')), 'media/og/manifest.json is in the repo');
  const man = JSON.parse(readFileSync(join(root, 'media/og/manifest.json'), 'utf8'));
  check(man.default === '/icons/og-image.jpg' && man.cards && man.cards['watch:the-whisper'] && man.cards['read:brave'], 'manifest lists the default image, a watch card and a devotion card');
  const def = readFileSync(join(dist, 'icons/og-image.jpg'));
  const defDims = jpegDimensions(def);
  check(defDims && defDims.width === 1200 && defDims.height === 630 && def.length <= 600 * 1024, `default og-image.jpg is 1200x630 and under 600 KB (${def.length} bytes)`);
  const ogDir = join(dist, 'media', 'og');
  const jpgs = existsSync(ogDir) ? readdirSync(ogDir).filter((n) => /\.jpe?g$/i.test(n)) : [];
  let bad = [];
  for (const n of jpgs) {
    const buf = readFileSync(join(ogDir, n));
    const d = jpegDimensions(buf);
    if (!d || d.width !== 1200 || d.height !== 630 || buf.length > 600 * 1024) bad.push(`${n} ${d && d.width}x${d && d.height} ${buf.length}`);
  }
  check(jpgs.length > 0 && bad.length === 0, `every generated card is 1200x630 JPEG <= 600 KB (${jpgs.length} files)`);
  const whisper = page('watch/the-whisper.html');
  const wHead = head(whisper);
  check(wHead.ogImage.includes('/media/og/watch-the-whisper') && wHead.card === 'summary_large_image', '/watch/the-whisper: generated card and summary_large_image');
  check(/property="og:video" content="https:\/\/media\.littlesaltandlight\.com\/reels\/the-whisper\.[0-9a-f]+\.mp4"/.test(whisper)
    && whisper.includes('property="og:video:secure_url"')
    && whisper.includes('property="og:video:type" content="video/mp4"')
    && whisper.includes('property="og:video:width"')
    && whisper.includes('property="og:video:height"')
    && /property="og:video:duration" content="20"/.test(whisper), '/watch/the-whisper: og:video points at the mp4, with type, size and duration');
  check(!/twitter:player/.test(whisper), '/watch/the-whisper: no twitter:player');
  const brave = head(page('read/brave.html'));
  check(brave.ogImage.includes('/media/og/read-brave') && brave.ogType === 'article', '/read/brave: generated title card');
  const home = head(page('index.html'));
  const play = head(page('play.html'));
  check(home.ogImage.endsWith('/icons/og-image.jpg'), 'home uses the site default jpeg');
  check(/\/media\/og\/play\.[a-f0-9]+\.jpg$/.test(play.ogImage), '/play uses the dedicated Little Light: Bible Stories card');
  const playHtml = page('play.html');
  check(/property="og:image:width" content="1200"/.test(playHtml) && /property="og:image:height" content="630"/.test(playHtml) && /property="og:image:type" content="image\/jpeg"/.test(playHtml), '/play card is a 1200x630 jpeg');
}
console.log(failures ? `\n${failures} build check(s) failed` : '\nAll build checks passed');
process.exit(failures ? 1 : 0);
