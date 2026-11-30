// Renders 1200x630 social sharing JPEGs (Open Graph / X cards).
//
//   npm run og            the site default, icons/og-image.jpg
//   node scripts/render-og.mjs --all
//                         default + one card per watch reel, devotion, series, the /play page,
//                         and any Listen story that has no landscape cover. Writes
//                         media/og/<key>.<hash>.jpg and media/og/manifest.json. Run this when
//                         posters or titles change; the Cloudflare Pages build only copies
//                         what is already in the repo (it does not need Playwright).
//   node scripts/render-og.mjs --play
//                         add or refresh only the /play card in media/og/ and the manifest.
//
// A card is a JPEG, 1200x630, aimed under 200 KB and never over 600 KB (WhatsApp's published
// limit). Art sits in the centre 630x630 so a square crop (Instagram story sticker) still shows
// the picture. Titles are copied word for word.
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchPublished, loadScripts, siteContent } from './prerender.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WIDTH = 1200;
const HEIGHT = 630;
const TARGET_BYTES = 200 * 1024;
const MAX_BYTES = 600 * 1024;

const htmlSource = readFileSync(resolve(root, 'index.html'), 'utf8');
const wordmark = htmlSource.match(/<a class="p-rwm"[^>]*>(<span class="wm"[\s\S]*?<\/svg>ght<\/span><\/span>)<\/a>/)[1].replace(/ style="--wm-d:[^"]*"/, '');
const owl = htmlSource.match(/<button class="p-owl"[^>]*>\s*(<svg[\s\S]*?<\/svg>)\s*<\/button>/)[1];
const branch = htmlSource.match(/<svg class="p-branch"[\s\S]*?<\/svg>/)[0];
const font = (file) => `url(data:font/woff2;base64,${readFileSync(resolve(root, 'fonts', file)).toString('base64')}) format('woff2')`;

const BASE_CSS = `
  @font-face { font-family: Parisienne; src: ${font('parisienne-normal-400.woff2')}; }
  @font-face { font-family: B; font-weight: 800; src: ${font('bricolage-normal-800.woff2')}; }
  @font-face { font-family: B; font-weight: 600; src: ${font('bricolage-normal-600.woff2')}; }
  @font-face { font-family: N; font-style: italic; font-weight: 400; src: ${font('newsreader-italic-400.woff2')}; }
  html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; }
  body { position: relative; color: #f6eedc; font-family: B, sans-serif;
    background: radial-gradient(70% 90% at 80% 20%, #33296a 0%, #1b1640 45%, #0f0d20 100%); }
  .stars { position: absolute; inset: 0; opacity: .85; pointer-events: none; background:
    radial-gradient(2px 2px at 7% 12%, #fff 50%, transparent 51%), radial-gradient(1.5px 1.5px at 19% 31%, #fff 50%, transparent 51%),
    radial-gradient(2px 2px at 38% 8%, #fff 50%, transparent 51%), radial-gradient(1.5px 1.5px at 52% 20%, #fff 50%, transparent 51%),
    radial-gradient(2px 2px at 66% 9%, #fff 50%, transparent 51%), radial-gradient(1.5px 1.5px at 94% 44%, #fff 50%, transparent 51%),
    radial-gradient(1.5px 1.5px at 58% 90%, #fff 50%, transparent 51%), radial-gradient(2px 2px at 29% 94%, #fff 50%, transparent 51%),
    radial-gradient(1.5px 1.5px at 3% 66%, #fff 50%, transparent 51%), radial-gradient(1.5px 1.5px at 47% 56%, #fff 50%, transparent 51%),
    radial-gradient(1.5px 1.5px at 76% 52%, #fff 50%, transparent 51%), radial-gradient(2px 2px at 88% 6%, #fff 50%, transparent 51%); }
  .moon { position: absolute; right: 120px; top: 64px; width: 150px; height: 150px; border-radius: 50%;
    background: radial-gradient(circle at 38% 36%, #fffbe8 0%, #fff1c4 55%, #f5d98a 100%);
    box-shadow: 0 0 60px 18px rgba(255,224,137,.35), 0 0 160px 60px rgba(245,194,107,.16); }
  .moon::after { content: ""; position: absolute; width: 22px; height: 22px; border-radius: 50%; left: 44px; top: 70px; background: rgba(214,180,110,.35);
    box-shadow: 46px -26px 0 -6px rgba(214,180,110,.3), 34px 30px 0 -8px rgba(214,180,110,.28); }
  .perch { position: absolute; right: 0; bottom: 96px; width: 470px; height: 220px; }
  .perch .p-branch { position: absolute; right: -14px; bottom: 0; width: 470px; height: 70px; overflow: visible; transform: scaleX(-1); }
  .p-branch .bark { fill: #4a3529; } .p-branch .hi { fill: none; stroke: #7a5a43; stroke-width: 1.6; stroke-linecap: round; opacity: .7; }
  .p-branch .twig { fill: none; stroke: #4a3529; stroke-width: 3; stroke-linecap: round; } .p-branch .leaf { fill: #3f6a4f; }
  .owl { position: absolute; left: 120px; bottom: 44px; width: 210px; height: 196px; }
  .owl .lid { display: none; }
  .wm { --wm-s: #F6EEDC; --wm-g1: #F5C26B; --wm-g2: #F4A38C; --wm-g0: #FFF6D8; --wm-glow: rgba(245,194,107,.45);
    font-family: Parisienne, cursive; font-size: 128px; line-height: 1.1; white-space: nowrap; display: inline-block; margin-left: -6px; }
  .wm-s { color: var(--wm-s); }
  .wm-l { background: linear-gradient(90deg, var(--wm-g1), var(--wm-g2)); -webkit-background-clip: text; background-clip: text; color: transparent; filter: drop-shadow(0 0 .2em var(--wm-glow)); }
  .wm-i { display: inline-block; width: .18em; height: .49em; vertical-align: baseline; overflow: visible; margin: 0 .02em 0 .04em; }
  .wm-a { stop-color: var(--wm-g1); } .wm-b { stop-color: var(--wm-g2); } .wm-c { stop-color: var(--wm-g0); }
  .wm-wick { stroke: var(--wm-g2); stroke-width: 1.4; stroke-linecap: round; fill: none; }
  .wm-halo { opacity: .8; } .wm-halo2, .wm-ember { opacity: 0; }
`;

function pageHtml(body, extraCss = '') {
  return `<!doctype html><html><head><style>${BASE_CSS}${extraCss}</style></head><body>${body}</body></html>`;
}

const DEFAULT_BODY = `
  <div class="stars"></div>
  <div class="moon"></div>
  <div class="perch">${branch}<div class="owl">${owl}</div></div>
  <div class="copy">
    <div class="kicker">Gentle encouragement for families</div>
    <div>${wordmark}</div>
    <p class="tag">Bible devotions, stories &amp; audio for families</p>
    <p class="sub">Read, watch, listen and pray together.</p>
    <div class="dots"><i style="background:#f7c23f"></i><i style="background:#ee8fb2"></i><i style="background:#e46a4c"></i><i style="background:#a07fd6"></i><i style="background:#69ba7e"></i></div>
  </div>
  <div class="url">littlesaltandlight.com</div>
`;
const DEFAULT_CSS = `
  .copy { position: absolute; left: 80px; top: 0; bottom: 0; width: 700px; display: flex; flex-direction: column; justify-content: center; gap: 18px; }
  .kicker { font-weight: 600; font-size: 22px; letter-spacing: .16em; text-transform: uppercase; color: #ffe08a; }
  .tag { margin: 0; font-weight: 800; font-size: 46px; line-height: 1.1; letter-spacing: -.01em; color: #f6eedc; max-width: 640px; }
  .sub { margin: 0; font-family: N, serif; font-style: italic; font-size: 30px; color: #d9d1ee; }
  .dots { display: flex; gap: 12px; margin-top: 6px; }
  .dots i { width: 18px; height: 18px; border-radius: 50%; }
  .url { position: absolute; left: 80px; bottom: 40px; font-weight: 600; font-size: 22px; color: #bdb6d6; letter-spacing: .02em; }
`;

// Poster is centred in the 630x630 safe square (x=285..915). Side columns hold the title.
const POSTER_CSS = `
  .safe { position: absolute; left: 285px; top: 0; width: 630px; height: 630px; display: flex; align-items: center; justify-content: center; }
  .frame { width: 354px; height: 598px; border-radius: 28px; overflow: hidden;
    box-shadow: 0 18px 40px rgba(0,0,0,.45); background: #0a0814; }
  .frame img { width: 100%; height: 100%; object-fit: cover; object-position: center; display: block; }
  .left { position: absolute; left: 48px; top: 0; bottom: 0; width: 220px; display: flex; flex-direction: column; justify-content: center; gap: 14px; }
  .right { position: absolute; right: 48px; top: 0; bottom: 0; width: 220px; display: flex; flex-direction: column; justify-content: center; gap: 16px; align-items: flex-start; }
  .kicker { font-weight: 600; font-size: 18px; letter-spacing: .14em; text-transform: uppercase; color: #ffe08a; }
  .title { margin: 0; font-weight: 800; font-size: 34px; line-height: 1.15; letter-spacing: -.01em; color: #f6eedc;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 6; overflow: hidden; }
  .wm-sm, .wm-sm .wm { font-size: 42px; }
  .url { font-weight: 600; font-size: 16px; color: #bdb6d6; letter-spacing: .02em; }
`;

const TITLE_CSS = `
  .accent { position: absolute; left: 50%; top: 0; bottom: 0; width: 630px; transform: translateX(-50%);
    background: radial-gradient(ellipse at 50% 40%, var(--accent, rgba(245,194,107,.18)) 0%, transparent 70%); pointer-events: none; }
  .centre { position: absolute; left: 285px; top: 0; width: 630px; height: 630px; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; gap: 16px; padding: 48px 36px; box-sizing: border-box; }
  .kicker { font-weight: 600; font-size: 20px; letter-spacing: .16em; text-transform: uppercase; color: #ffe08a; }
  .title { margin: 0; font-weight: 800; font-size: 48px; line-height: 1.12; letter-spacing: -.015em; color: #f6eedc;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden; max-width: 560px; }
  .wm-sm, .wm-sm .wm { font-size: 56px; }
  .url { position: absolute; left: 0; right: 0; bottom: 36px; text-align: center; font-weight: 600; font-size: 20px; color: #bdb6d6; letter-spacing: .02em; }
`;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function posterBody({ title, kicker, posterSrc }) {
  return `
  <div class="stars"></div>
  <div class="left">
    <div class="kicker">${esc(kicker)}</div>
    <p class="title">${esc(title)}</p>
  </div>
  <div class="safe"><div class="frame"><img src="${esc(posterSrc)}" alt=""></div></div>
  <div class="right">
    <div class="wm wm-sm">${wordmark}</div>
    <div class="url">littlesaltandlight.com</div>
  </div>`;
}

function titleBody({ title, kicker, accent }) {
  const style = accent ? ` style="--accent:${esc(accent)}"` : '';
  return `
  <div class="stars"></div>
  <div class="accent"${style}></div>
  <div class="centre">
    <div class="wm wm-sm">${wordmark}</div>
    <div class="kicker">${esc(kicker)}</div>
    <p class="title">${esc(title)}</p>
  </div>
  <div class="url">littlesaltandlight.com</div>`;
}

async function jpegShot(page, max = TARGET_BYTES) {
  let best = null;
  for (const quality of [84, 76, 68, 60, 52, 44, 36]) {
    const buf = await page.screenshot({ type: 'jpeg', quality });
    best = buf;
    if (buf.length <= max) return buf;
  }
  if (best.length > MAX_BYTES) {
    const q = 28;
    best = await page.screenshot({ type: 'jpeg', quality: q });
  }
  if (best.length > MAX_BYTES) throw new Error('JPEG still over 600 KB after compression (' + best.length + ' bytes)');
  return best;
}

async function renderToBuffer(browser, html, max = TARGET_BYTES) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([document.fonts.ready, Promise.all([...document.images].map((img) => img.complete ? null : new Promise((res) => { img.onload = img.onerror = res; })))]));
  // A short beat so remote posters finish painting.
  await new Promise((r) => setTimeout(r, 50));
  const buf = await jpegShot(page, max);
  await page.close();
  return buf;
}

function hashName(prefix, buf) {
  const h = createHash('sha256').update(buf).digest('hex').slice(0, 8);
  return `${prefix}.${h}.jpg`;
}

async function writeHashed(dir, prefix, buf) {
  const name = hashName(prefix, buf);
  const path = resolve(dir, name);
  await writeFile(path, buf);
  return { name, path, bytes: buf.length };
}

// A cover already good for a wide card: landscape, at least 600px wide, aspect no narrower than 4:3.
export function isLandscapeCover(item, fileRoot = root) {
  const u = item && (item.image || item.poster);
  if (!u) return false;
  const w = +item.imageWidth || 0, h = +item.imageHeight || 0;
  if (w && h) return w >= 600 && w / h >= 1.3 && w / h <= 4;
  if (/^https?:/i.test(u)) return false;
  const file = resolve(fileRoot, String(u).replace(/^\//, ''));
  if (!existsSync(file)) return false;
  const dims = jpegDimensions(readFileSync(file));
  if (!dims) return false;
  return dims.width >= 600 && dims.width / dims.height >= 1.3 && dims.width / dims.height <= 4;
}

export function jpegDimensions(buf) {
  if (!buf || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i < buf.length - 8) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return { height: (buf[i + 5] << 8) | buf[i + 6], width: (buf[i + 7] << 8) | buf[i + 8] };
    }
    const size = (buf[i + 2] << 8) | buf[i + 3];
    i += 2 + size;
  }
  return null;
}

function localOrRemote(src, fileRoot = root) {
  if (!src) return '';
  if (/^https?:/i.test(src)) return src;
  const file = resolve(fileRoot, String(src).replace(/^\//, ''));
  if (!existsSync(file)) return '';
  const data = readFileSync(file);
  const mime = /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg';
  return `data:${mime};base64,${data.toString('base64')}`;
}


// Play page: the official /play hero illustration (hills, sun, path, lamp, sheep)
// plus the page's own title and subtitle, word for word. Target under 90 KB.
const PLAY_TITLE = 'Little Light: Bible Stories';
const PLAY_SUB = 'A free, gentle Bible adventure for ages 5–8';
const PLAY_ALT = 'Little Light: Bible Stories — a free, gentle Bible adventure for ages 5–8';
const PLAY_MAX = 90 * 1024;

const PLAY_HERO = `<svg viewBox="0 0 320 190" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <rect width="320" height="190" fill="#8fd0a0"/>
  <g fill="#fffdf5">
    <g transform="translate(18,18) scale(.55)" opacity=".95">
      <circle cx="30" cy="34" r="17"/><circle cx="54" cy="24" r="22"/><circle cx="80" cy="31" r="18"/><circle cx="98" cy="38" r="12"/>
      <rect x="18" y="34" width="88" height="17" rx="8.5"/>
    </g>
    <g transform="translate(200,28) scale(.38)" opacity=".7">
      <circle cx="30" cy="34" r="17"/><circle cx="54" cy="24" r="22"/><circle cx="80" cy="31" r="18"/><circle cx="98" cy="38" r="12"/>
      <rect x="18" y="34" width="88" height="17" rx="8.5"/>
    </g>
  </g>
  <circle cx="250" cy="48" r="24" fill="#fff3c4"/>
  <path d="M0 120 Q80 70 170 110 T320 95 V190 H0Z" fill="#69ba7e"/>
  <path d="M0 150 Q100 115 210 140 T320 135 V190 H0Z" fill="#3f8a55"/>
  <path d="M150 190 Q170 160 150 140 Q135 125 160 110" fill="none" stroke="#fbf3dd" stroke-width="8" stroke-linecap="round" opacity=".7"/>
  <circle cx="160" cy="104" r="8" fill="#fff6d1"/>
  <ellipse cx="80" cy="132" rx="14" ry="9" fill="#fff"/><circle cx="92" cy="127" r="5" fill="#fff"/>
</svg>`;

function playBody() {
  return `
  <div class="stars"></div>
  <div class="centre">
    <p class="title">${esc(PLAY_TITLE)}</p>
    <div class="art">${PLAY_HERO}</div>
    <p class="sub">${esc(PLAY_SUB)}</p>
    <div class="wm wm-sm">${wordmark}</div>
  </div>
  <div class="url">littlesaltandlight.com</div>`;
}

const PLAY_CSS = `
  .centre { position: absolute; left: 285px; top: 0; width: 630px; height: 630px; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; gap: 16px; padding: 36px 28px 56px; box-sizing: border-box; }
  .title { margin: 0; font-weight: 800; font-size: 42px; line-height: 1.12; letter-spacing: -.015em; color: #f6eedc; max-width: 580px; }
  .art { width: 580px; flex: 0 0 auto; border-radius: 28px 36px 22px 40px / 36px 22px 40px 26px; overflow: hidden; box-shadow: 0 18px 40px rgba(0,0,0,.35); line-height: 0; }
  .art svg { display: block; width: 100%; height: auto; }
  .sub { margin: 0; font-family: N, serif; font-style: italic; font-size: 24px; line-height: 1.3; color: #d9d1ee; max-width: 560px; }
  .wm-sm, .wm-sm .wm { font-size: 40px; }
  .url { position: absolute; left: 0; right: 0; bottom: 28px; text-align: center; font-weight: 600; font-size: 18px; color: #bdb6d6; letter-spacing: .02em; }
`;

export async function generateShareCards(fileRoot = root, { log = console.log, fetchImpl = fetch } = {}) {
  const outDir = resolve(fileRoot, 'media', 'og');
  await mkdir(outDir, { recursive: true });
  const scripts = await loadScripts(fileRoot);
  const data = process.env.PRERENDER_STUDIO === '0' ? { posts: [], settings: {}, ok: false, why: 'PRERENDER_STUDIO=0' } : await fetchPublished(scripts.cfg, fetchImpl);
  if (!data.ok) log(`render-og: Studio posts not included (${data.why}); built-in posts only.`);
  const site = siteContent(scripts, data);
  const browser = await chromium.launch();
  const cards = {};
  const written = [];

  const add = async (key, prefix, buf, alt) => {
    const file = await writeHashed(outDir, prefix, buf);
    cards[key] = { path: '/media/og/' + file.name, width: WIDTH, height: HEIGHT, type: 'image/jpeg', alt, bytes: file.bytes };
    written.push({ key, ...file, alt });
    log(`  ${key}: ${file.name} (${file.bytes} bytes)`);
  };

  // Site default (also icons/og-image.jpg, a stable new URL vs the old PNG).
  const defBuf = await renderToBuffer(browser, pageHtml(DEFAULT_BODY, DEFAULT_CSS));
  await writeFile(resolve(fileRoot, 'icons', 'og-image.jpg'), defBuf);
  log(`icons/og-image.jpg (${defBuf.length} bytes)`);

  // Watch: one card per reel. Prefer the 9:16 poster, centred; otherwise a title card.
  for (const r of site.reels) {
    const slug = scripts.S.slugify ? (r.slug || scripts.S.slugify(r.title)) : (r.slug || 'reel');
    const key = 'watch:' + slug;
    const kicker = r.series ? r.series : 'Watch';
    const posterSrc = localOrRemote(r.poster, fileRoot);
    let buf;
    if (posterSrc) {
      try { buf = await renderToBuffer(browser, pageHtml(posterBody({ title: r.title, kicker, posterSrc }), POSTER_CSS)); }
      catch (err) { log(`  ${key}: poster failed (${err.message}); title card instead`); }
    }
    if (!buf) buf = await renderToBuffer(browser, pageHtml(titleBody({ title: r.title, kicker }), TITLE_CSS));
    await add(key, 'watch-' + slug, buf, r.title);
  }

  // Series: first episode poster when we have one, plus the series name.
  for (const s of site.series) {
    const slug = scripts.S.slugify(s.series);
    const key = 'series:' + slug;
    const cover = (s.reels || []).find((r) => r.poster);
    const posterSrc = cover ? localOrRemote(cover.poster, fileRoot) : '';
    let buf;
    if (posterSrc) {
      try { buf = await renderToBuffer(browser, pageHtml(posterBody({ title: s.series, kicker: 'Bible story series', posterSrc }), POSTER_CSS)); }
      catch (err) { log(`  ${key}: poster failed (${err.message})`); }
    }
    if (!buf) buf = await renderToBuffer(browser, pageHtml(titleBody({ title: s.series, kicker: 'Bible story series' }), TITLE_CSS));
    await add(key, 'series-' + slug, buf, s.series);
  }

  // Listen: only stories that do not already have a landscape cover.
  for (const x of site.stories || []) {
    if (isLandscapeCover(x, fileRoot)) { log(`  listen:${x.slug}: keeping existing landscape cover`); continue; }
    const key = 'listen:' + x.slug;
    const kicker = x.series || 'Listen';
    const buf = await renderToBuffer(browser, pageHtml(titleBody({ title: x.seoTitle || x.title, kicker }), TITLE_CSS));
    await add(key, 'listen-' + x.slug, buf, x.seoTitle || x.title);
  }

  // Read: a title card for every devotion.
  for (const d of site.devotions) {
    const key = 'read:' + d.slug;
    const kicker = (d.kicker || 'Devotion').split('·')[0].trim() || 'Devotion';
    const accent = d.color ? hexToRgba(d.color, 0.22) : '';
    const buf = await renderToBuffer(browser, pageHtml(titleBody({ title: d.title, kicker, accent }), TITLE_CSS));
    await add(key, 'read-' + d.slug, buf, d.title);
  }

  const playBuf = await renderToBuffer(browser, pageHtml(playBody(), PLAY_CSS), PLAY_MAX);
  await add('page:play', 'play', playBuf, PLAY_ALT);

  await browser.close();

  // Drop older hashed cards this run did not rewrite, so the folder does not grow without bound.
  const keep = new Set(written.map((w) => w.name));
  for (const name of await readdir(outDir)) {
    if (name === 'manifest.json') continue;
    if (!keep.has(name) && /\.jpe?g$/i.test(name)) await rm(resolve(outDir, name));
  }

  const manifest = { default: '/icons/og-image.jpg', generatedAt: new Date().toISOString(), cards: {} };
  for (const [k, v] of Object.entries(cards)) {
    const { bytes, ...rest } = v;
    manifest.cards[k] = rest;
  }
  await writeFile(resolve(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  log(`render-og: ${written.length} cards, default ${defBuf.length} bytes${data.ok ? ', Studio posts included' : ''}.`);
  return { cards, defaultBytes: defBuf.length, written, site };
}

function hexToRgba(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return '';
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export async function generatePlayCard(fileRoot = root, { log = console.log } = {}) {
  const outDir = resolve(fileRoot, 'media', 'og');
  await mkdir(outDir, { recursive: true });
  const manifestPath = resolve(outDir, 'manifest.json');
  let manifest = { default: '/icons/og-image.jpg', generatedAt: new Date().toISOString(), cards: {} };
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!manifest.cards) manifest.cards = {};
  } catch { /* first card in an empty folder */ }
  const prev = manifest.cards['page:play'];
  const browser = await chromium.launch();
  const buf = await renderToBuffer(browser, pageHtml(playBody(), PLAY_CSS), PLAY_MAX);
  await browser.close();
  const file = await writeHashed(outDir, 'play', buf);
  manifest.cards['page:play'] = { path: '/media/og/' + file.name, width: WIDTH, height: HEIGHT, type: 'image/jpeg', alt: PLAY_ALT };
  manifest.generatedAt = new Date().toISOString();
  if (prev && prev.path) {
    const oldName = prev.path.split('/').pop();
    if (oldName && oldName !== file.name) {
      try { await rm(resolve(outDir, oldName)); } catch { /* already gone */ }
    }
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  log(`page:play: ${file.name} (${file.bytes} bytes)`);
  return { file, bytes: file.bytes, path: '/media/og/' + file.name };
}

const isMain = process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href;
if (isMain) {
  if (process.argv.includes('--all')) await generateShareCards(root);
  else if (process.argv.includes('--play')) await generatePlayCard(root);
  else {
    const { chromium: cr } = await import('playwright');
    const browser = await cr.launch();
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    await page.setContent(pageHtml(DEFAULT_BODY, DEFAULT_CSS));
    await page.evaluate(() => document.fonts.ready);
    const buf = await jpegShot(page);
    await writeFile(resolve(root, 'icons', 'og-image.jpg'), buf);
    await browser.close();
    console.log(`icons/og-image.jpg rendered (1200 x 630, ${buf.length} bytes)`);
  }
}
