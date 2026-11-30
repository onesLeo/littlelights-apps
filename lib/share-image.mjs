// Share-preview images (Open Graph / X): 1200x630 JPEGs in media/og/, plus the site default
// at /icons/og-image.jpg. Written by scripts/render-og.mjs at generation time; the build copies
// them. Pages Functions look the card up from /media/og/manifest.json when a post is published
// after the last generation; if there is no card they use the default image, not a 9:16 poster.
import '../js/seo.js';

const SITE = (globalThis.LL_SEO && globalThis.LL_SEO.SITE) || 'https://littlesaltandlight.com';
export const DEFAULT_IMAGE_PATH = '/icons/og-image.jpg';
export const DEFAULT_IMAGE = SITE + DEFAULT_IMAGE_PATH;
export const EMPTY_MANIFEST = { default: DEFAULT_IMAGE_PATH, cards: {} };

function abs(path) {
  if (!path) return '';
  return /^https?:/i.test(path) ? path : SITE + (path.startsWith('/') ? path : '/' + path);
}

export function shareKey(page) {
  const SEO = globalThis.LL_SEO;
  if (!page) return '';
  if (page.kind === 'reel' && page.item) return 'watch:' + (SEO ? SEO.reelSlug(page.item) : page.item.slug || '');
  if (page.kind === 'devotion' && page.item && page.item.slug) return 'read:' + page.item.slug;
  if (page.kind === 'story' && page.item && page.item.slug) return 'listen:' + page.item.slug;
  if (page.kind === 'series' && page.item && page.item.series) return 'series:' + (SEO ? SEO.slugify(page.item.series) : page.item.series);
  if (page.tab === 'play' && !page.kind) return 'page:play';
  return '';
}

// Attach a generated card to page.meta when the manifest has one. A bedtime story that already
// has its own landscape cover keeps it. A video never uses its 9:16 poster as the share image.
export function applyShareImage(page, manifest) {
  const cards = (manifest && manifest.cards) || {};
  const key = shareKey(page);
  const card = key && cards[key];
  if (card && card.path) {
    page.meta.image = abs(card.path);
    page.meta.imageWidth = card.width || 1200;
    page.meta.imageHeight = card.height || 630;
    page.meta.imageType = card.type || 'image/jpeg';
    if (card.alt) page.meta.imageAlt = card.alt;
    return page;
  }
  if (page.kind === 'reel') {
    page.meta.image = '';
    page.meta.imageWidth = 0;
    page.meta.imageHeight = 0;
    page.meta.imageType = '';
    page.meta.imageAlt = '';
  }
  return page;
}

export async function loadManifestFromAssets(context) {
  try {
    const res = await context.env.ASSETS.fetch(new URL('/media/og/manifest.json', context.request.url));
    if (!res.ok) return EMPTY_MANIFEST;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    // The test double (and a missed asset) may return the HTML shell for any path.
    if (ct && !ct.includes('json') && !ct.includes('text/plain') && !ct.includes('octet-stream')) return EMPTY_MANIFEST;
    const data = await res.json();
    if (!data || typeof data !== 'object' || typeof data.cards !== 'object') return EMPTY_MANIFEST;
    return data;
  } catch (err) {
    return EMPTY_MANIFEST;
  }
}

// Seconds from a reel's `seconds` or `len` ("0:41" / "1:16").
export function videoSeconds(r) {
  if (!r) return 0;
  if (typeof r.seconds === 'number' && r.seconds > 0) return Math.round(r.seconds);
  const len = r.len;
  if (typeof len === 'number' && len > 0) return Math.round(len);
  if (typeof len === 'string' && /^\d+(:\d{2}){1,2}$/.test(len.trim())) {
    return len.trim().split(':').map(Number).reduce((t, x) => t * 60 + x, 0);
  }
  return 0;
}

// SOF0/1/2 dimensions from a JPEG buffer (no other formats).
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
