// Smoke test: loads the app at phone and computer sizes and checks the main journeys.
// Run: npm test   (screenshots go to test-results/)
import '../tests/support/no-live-db.mjs';
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { serve } from '../scripts/serve.mjs';

const server = await serve(0);
const base = `http://localhost:${server.address().port}/`;
mkdirSync('test-results', { recursive: true });
const browser = await chromium.launch();
// TEST-ONLY: the 3 placeholder reels ship hidden by default (only The Broken Crayon, First Day Jitters, The Last Straw and The Whisper show); these UI
// tests still need several reels, so every context gets them un-hidden. tests/reelsound.mjs
// checks the shipped default.
const unhide = (src) => src.replace(/\{ hidden: true, /g, '{ ');
const shippedContent = unhide(await (await fetch(base + 'js/content.js')).text());
const newContext0 = browser.newContext.bind(browser);
browser.newContext = async (...a) => { const c = await newContext0(...a); await c.route('**/js/content.js', (r) => r.fulfill({ contentType: 'text/javascript', body: shippedContent })); return c; };
let failures = 0;

function check(ok, label) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) failures++;
}

async function openApp(viewport, sw = true, versesOn = true) {
  // Service workers would fetch the real js/config.js past the route below, so tests that change
  // what the page loads block them.
  const context = await browser.newContext({ viewport, acceptDownloads: true, ...(sw ? {} : { serviceWorkers: 'block' }) });
  // Block external font requests so the test does not depend on the network.
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  // Tests run in local mode so they never touch the real database.
  await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  // Verses is "coming soon" by default; the computer checks below need it on.
  if (versesOn) await context.addInitScript(() => localStorage.setItem('ll.settings.v1', JSON.stringify({ nav: { menus: { verses: 'on' } }, content: { verses: true } })));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.waitForSelector('#app[data-ready]');
  return { context, page, errors };
}

// ---------- short desktop window: Today scrolls to the very last card ----------
{
  const { context, page, errors } = await openApp({ width: 1024, height: 500 }, false);
  const r = await page.evaluate(() => {
    const v = document.querySelector('.v-today'); v.scrollTop = 1e6;
    const last = [...document.querySelectorAll('#pFeed .p-slide, .v-today .p-sidecard')].reduce((m, e) => Math.max(m, e.getBoundingClientRect().bottom), 0);
    const stage = document.querySelector('.v-today .p-stage');
    return { last, bottom: v.getBoundingClientRect().bottom, clipped: stage.scrollHeight > stage.clientHeight + 2 };
  });
  check(!r.clipped && r.last <= r.bottom, `1024x500: Today scrolls to the last card (${Math.round(r.last)} <= ${Math.round(r.bottom)})`);
  check(errors.length === 0, '1024x500: no script errors');
  await context.close();
}

// ---------- phone ----------
{
  const { context, page, errors } = await openApp({ width: 390, height: 844 }, false, false);
  const onView = () => page.$eval('.p-view.on', (v) => v.dataset.view);
  const soonOpen = () => page.$eval('#pSoon', (s) => s.classList.contains('on'));

  // Built-in default (no setting saved): Verses is hidden from the menus (SWA audit, Oct 2026).
  check(!(await page.isVisible('.p-tab[data-tab="verses"]')) && !(await page.isVisible('.p-ring[data-go="verses"]')), 'nav: Verses is hidden by default');
  // Set to "coming soon" in the Studio: the tab shows, marked Soon, and every way in shows the message.
  await page.evaluate(() => localStorage.setItem('ll.settings.v1', JSON.stringify({ nav: { menus: { verses: 'coming_soon' } } })));
  await page.reload();
  await page.waitForSelector('#app[data-ready]');
  check(await page.isVisible('.p-tab[data-tab="verses"]'), 'nav: Verses tab stays visible while coming soon');
  check(await page.$eval('.p-tab[data-tab="verses"]', (t) => t.getAttribute('aria-label') === 'Verses, coming soon' && getComputedStyle(t, '::after').content.includes('Soon')), 'nav: a coming-soon tab is marked Soon (and says so to screen readers)');
  await page.click('.p-tab[data-tab="verses"]');
  await page.waitForTimeout(150);
  check(await soonOpen(), 'nav: tapping Verses shows the coming-soon message');
  check((await onView()) === 'today' && !page.url().includes('#verses'), 'nav: Verses section is not opened');
  check((await page.$eval('#pSoonTitle', (t) => t.textContent)) === 'Verses is coming soon', 'nav: message names the menu');
  await page.click('[data-soon-close]');
  check(!(await soonOpen()), 'nav: Okay closes the message');
  // Phone Today no longer repeats the tab bar as a row of round shortcuts (SWA audit).
  check(!(await page.isVisible('.p-rings .p-ring')) && await page.isVisible('.p-rings .p-rwm'), 'phone: Today keeps the wordmark but not the duplicate section shortcuts');
  await page.goto(base + '#verses');
  await page.waitForSelector('#app[data-ready]');
  await page.waitForTimeout(150);
  check(await soonOpen(), 'nav: an old #verses link shows the message too');
  await page.keyboard.press('Escape');
  check(!(await soonOpen()), 'nav: Escape closes the message');
  check(!(await page.$('#pFeed [data-go="verses"], #pFeed [data-save-verse]')), 'nav: with verses off by default there is no More verses or Save image button');
  await page.goto(base + '#verses');
  await page.waitForSelector('#app[data-ready]');
  check(await soonOpen() && (await onView()) === 'today', 'nav: opening #verses directly shows the message');
  await page.click('[data-soon-close]');

  // A saved setting: hidden menus disappear, a custom message (as text, never HTML) is used.
  await page.evaluate(() => localStorage.setItem('ll.settings.v1', JSON.stringify({ nav: { menus: { verses: 'coming_soon', play: 'hidden' }, message: '<img src=x> Soon!' } })));
  await page.reload();
  await page.waitForSelector('#app[data-ready]');
  check(!(await page.isVisible('.p-tab[data-tab="play"]')) && !(await page.isVisible('.p-ring[data-go="play"]')), 'nav: a hidden menu is removed from the tab bar and Today');
  await page.goto(base + '#play');
  await page.waitForSelector('#app[data-ready]');
  check((await onView()) === 'today' && !(await soonOpen()), 'nav: #play goes to Today when Play is hidden');
  await page.click('.p-tab[data-tab="verses"]');
  await page.waitForTimeout(150);
  check((await page.$eval('#pSoonMsg', (m) => m.textContent)) === '<img src=x> Soon!' && !(await page.$('#pSoonMsg img')), 'nav: custom message is shown as text');
  await page.click('[data-soon-close]');

  // Approved copy: free game, official Get it on Google Play badge, no dead sign-up form, no audio-less Listen button.
  const html = await page.content();
  check(html.includes('A free, gentle Bible adventure for ages 5–8</h2>') && html.includes('Little Light: Bible Stories is completely free. No ads, no purchases, nothing to unlock.'), 'copy: short Play headline, the free-game details in the text below');
  check(!html.includes('App Store') && !html.includes('Play the free preview') && !html.includes('Free preview'), 'copy: no App Store badge, preview button or Free preview status');
  const playBadge = 'https://play.google.com/store/apps/details?id=com.littlesaltandlight.littlelight';
  const badges = await page.$$eval('a.p-play-badge', (as) => as.map((a) => ({
    href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'),
    alt: a.querySelector('img') && a.querySelector('img').getAttribute('alt'),
    src: a.querySelector('img') && a.querySelector('img').getAttribute('src'),
    w: a.querySelector('img') && a.querySelector('img').getAttribute('width'),
    h: a.querySelector('img') && a.querySelector('img').getAttribute('height'),
  })));
  check(badges.length === 3 && badges.every((b) => b.href === playBadge && b.target === '_blank' && b.rel === 'noopener' && b.alt === 'Get it on Google Play' && b.src === '/media/store/get-it-on-google-play.f72611e2.png' && b.w === '646' && b.h === '250'), 'copy: three self-hosted Get it on Google Play badges (Play, Today slide, Today sidebar) with official alt text, size and a new-tab link');
  check(!html.includes('14-day closed test') && !html.includes('Coming to Android') && !html.includes('Coming to Google Play'), 'copy: closed-test store lines are gone now that the game is on Google Play');
  check(!(await page.$('.p-stores .p-join, .p-stores a[href$="/join"]')), 'copy: the Play page store row is the official badge, not Join the testers');
  const statuses = await page.$$eval('#pMap .st', (s) => s.map((x) => x.textContent.trim()));
  check(statuses.length === 5 && statuses.every((x) => x === 'Play now'), 'copy: every journey row is tagged Play now');
  const liveLinks = await page.$$eval('a.p-live', (as) => as.map((a) => ({
    href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'),
    label: a.getAttribute('aria-label'),
    text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
    dotHidden: !!(a.querySelector('.p-live-dot') && a.querySelector('.p-live-dot').getAttribute('aria-hidden') === 'true'),
  })));
  check(liveLinks.length === 2 && liveLinks.every((l) => l.href === playBadge && l.target === '_blank' && l.rel === 'noopener' && l.label === 'Little Light: Bible Stories is now on Google Play' && l.text.includes('LIVE') && l.text.includes('Little Light: Bible Stories is now on Google Play') && l.dotHidden), 'copy: two home live announcements (welcome + first Today slide) point at the Play listing in a new tab, with an aria-hidden live dot');
  check(!(await page.$('#pNewsEmail')) && /sc-news[\s\S]{0,400}<a class="p-btn" href="\/join">Join the list<\/a>/.test(html), 'copy: the newsletter card links to the sign-up form (/join)');
  check(html.includes('>Add Salt and Light to your home screen<'), 'copy: install button label');
  check(!(await page.$('.p-slide.s2 [data-ep], .p-slide [data-sheet="0"] + [data-ep]')), 'copy: Today devotion card has no Listen button');
  check(await page.evaluate(() => window.LL_CONTENT.verses.some((v) => v.ref === 'Proverbs 17:17' && v.text === 'A friend loves at all times; and a brother is born for adversity.')), 'copy: Proverbs 17:17 is the full WEB verse');

  check((await page.title()).startsWith('Salt and Light — ') && (await page.getAttribute('.p-brand .wm', 'aria-label')) === 'Salt and Light', 'brand: site is called Salt and Light');
  // Calligraphy wordmark: accessible name, candle i, alignment and contrast.
  const wm = await page.evaluate(async () => {
    await document.fonts.load('22px Parisienne');
    const all = [...document.querySelectorAll('.wm')];
    const ids = all.map((w) => w.querySelector('linearGradient').id);
    const lum = (c) => { const v = c.match(/\d+(\.\d+)?/g).slice(0, 3).map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const vis = document.querySelector('.p-logo .wm:not(.wm-onlight)').cloneNode(true); vis.style.fontSize = '22px'; document.getElementById('app').appendChild(vis);
    const l = vis.querySelector('.wm-l'); const svg = l.querySelector('svg');
    const probe = document.createElement('span'); probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    l.appendChild(probe);
    const base = probe.getBoundingClientRect().bottom; probe.remove();
    const fs = parseFloat(getComputedStyle(vis).fontSize);
    const stem = svg.querySelector('rect').getBoundingClientRect();
    return {
      n: all.length, labels: all.every((w) => w.getAttribute('role') === 'img' && w.getAttribute('aria-label') === 'Salt and Light'),
      hidden: all.every((w) => w.querySelector('svg').getAttribute('aria-hidden') === 'true' && [...w.children].every((c) => c.getAttribute('aria-hidden') === 'true')),
      unique: new Set(ids).size === ids.length, font: getComputedStyle(vis).fontFamily.includes('Parisienne') && document.fonts.check('22px Parisienne'),
      baseline: Math.abs(stem.bottom - base) / fs, xh: Math.abs((stem.bottom - stem.top) - 0.36 * fs) / fs,
      creamOnNavy: ratio(getComputedStyle(vis.querySelector('.wm-s')).color, 'rgb(15,13,32)'),
      plumOnLight: ratio(getComputedStyle(document.querySelector('.wm-onlight .wm-s')).color, 'rgb(251,246,238)'),
      plumOnNavy: ratio('rgb(59,31,74)', 'rgb(15,13,32)'),
      layers: ['.wm-sway', '.wm-flame', '.wm-fo', '.wm-fc', '.wm-halo', '.wm-ember'].map((q) => { const s = getComputedStyle(svg.querySelector(q)); return [s.animationName, s.animationDuration, s.transformOrigin]; }),
      phases: new Set(all.map((w) => w.style.getPropertyValue('--wm-d'))).size,
      flameBase: (() => { const r = svg.querySelector('.wm-flame').getBoundingClientRect(); return r.bottom; })(), stemTop: stem.top,
      _: vis.remove(),
    };
  });
  check(wm.n >= 5 && wm.labels && wm.hidden, 'wordmark: every header logo is labelled "Salt and Light" with the candle hidden from screen readers');
  check(wm.unique, 'wordmark: each candle has its own gradient id');
  check(wm.font, 'wordmark: self-hosted Parisienne is loaded');
  check(wm.baseline < 0.03 && wm.xh < 0.03, `wordmark: candle sits on the baseline and reaches the x-height (${wm.baseline.toFixed(3)}em, ${wm.xh.toFixed(3)}em)`);
  check(wm.plumOnNavy < 3 && wm.creamOnNavy >= 7 && wm.plumOnLight >= 7, `wordmark: cream on the navy header, plum only on light backgrounds (${wm.creamOnNavy.toFixed(1)}:1, ${wm.plumOnLight.toFixed(1)}:1)`);
  check(wm.layers.every(([n]) => n.startsWith('wm-')) && new Set(wm.layers.map(([, d]) => d)).size === 6, `wordmark: six flame layers animate on different (prime) durations ${wm.layers.map(([, d]) => d).join(' ')}`);
  check(wm.phases >= 5, 'wordmark: each wordmark flickers out of phase');
  check(wm.flameBase <= wm.stemTop + 1, 'wordmark: flame stays above the wick, anchored at its base');
  check(html.includes('<meta name="application-name" content="Salt and Light">') && html.includes('<meta name="apple-mobile-web-app-title" content="Salt and Light">'), 'brand: app name meta tags');
  check((html.match(/Little Light: Bible Stories/g) || []).length >= 3, 'brand: the game keeps its name');
  // Everything on for the rest of the journey.
  await page.evaluate(() => localStorage.setItem('ll.settings.v1', JSON.stringify({ nav: { menus: { verses: 'on' } }, content: { verses: true } })));
  await page.goto(base + '#today');
  await page.reload();
  await page.waitForSelector('#app[data-ready]');
  await page.click('.p-tab[data-tab="play"]');
  await page.waitForTimeout(150);
  const badgeBox = await page.$eval('.p-stores .p-play-badge img', (img) => {
    const r = img.getBoundingClientRect();
    return { w: r.width, h: r.height, vis: r.height * 168 / 250 };
  });
  check(badgeBox.vis >= 28 && badgeBox.w >= 100, `copy: Play page badge meets Google's 28px minimum visible height (${badgeBox.vis.toFixed(1)}px visible, ${Math.round(badgeBox.w)}×${Math.round(badgeBox.h)} image)`);
  const phonePlay = await page.evaluate(() => {
    const stops = [...document.querySelectorAll('#pMap .p-stop')].map((e) => e.getBoundingClientRect());
    const badge = document.querySelector('.p-stores .p-play-badge').getBoundingClientRect();
    const last = stops[stops.length - 1];
    return { n: stops.length, below: badge.top >= last.bottom - 1 };
  });
  check(phonePlay.n === 5 && phonePlay.below, 'copy: on a phone the Play badge stays under the journey list');
  await page.click('.p-tab[data-tab="today"]');

  for (const tab of ['watch', 'listen', 'read', 'verses', 'play', 'today']) {
    await page.click(`.p-tab[data-tab="${tab}"]`);
    await page.waitForTimeout(150);
    check((await onView()) === tab, `phone: ${tab} tab opens`);
    check(new URL(page.url()).pathname === (tab === 'today' ? '/' : `/${tab}`) || (tab === 'verses' && new URL(page.url()).pathname === '/'), `phone: ${tab} tab updates the address (a real path, no #)`);
  }
  await page.screenshot({ path: 'test-results/phone-today.png' });

  const nav = await page.$eval('.p-tabs', (n) => n.getBoundingClientRect().top);
  check(nav > 700, 'phone: menu sits at the bottom');

  await page.click('.p-tab[data-tab="listen"]');
  await page.waitForTimeout(150);
  check((await onView()) === 'listen', 'phone: the Listen tab opens Listen');
  check(await page.$eval('.v-listen', (v) => v.classList.contains('p-one-ep') === (window.LL_CONTENT.episodes.length === 1)) && (window => true)(), 'phone: Listen does not repeat a single episode under the groups');

  const rows = await page.evaluate(() => window.LL_CONTENT.episodes.map((e) => e.title));
  check(rows.length === 1 && rows[0].includes('Psalm 56:3'), `listen: only episodes with a recording are listed (${rows.length})`);
  check((await page.$$('.v-listen button.p-row[data-ep]')).length === 0 && !(await page.isVisible('#pLgDevotion')) && !(await page.isVisible('#pLgPrayer')) && await page.isVisible('#pGnWrap'), 'listen: one recording sits in the featured card, so Prayers and Devotions stay hidden and Bedtime stories shows');
  check(await page.evaluate(() => window.LL_CONTENT.episodes.every((e) => e.src)), 'listen: no silent placeholder episodes remain');
  check(await page.isVisible('.p-now [data-fa="play"]'), 'listen: This week plays the Psalm 56:3 devotion');
  check((await page.$$('[data-ep="-1"]')).length === 0, 'no buttons point at a left-out episode');
  await page.click('.p-tab[data-tab="read"]');
  await page.waitForTimeout(150);
  check(!(await page.$eval('#pCards', (c) => c.textContent.includes('▶ Audio'))), 'read: devotions without a recording show no audio badge');
  await page.click('#pCards .p-card');
  await page.waitForTimeout(250);
  check(!(await page.$('#pArticle [data-ep]')), 'read: a devotion without a recording has no Listen button');
  await page.keyboard.press('Escape');
  await page.click('.p-tab[data-tab="listen"]');
  await page.waitForTimeout(150);
  await page.click('.p-tab[data-tab="today"]');
  await page.waitForTimeout(150);
  await page.evaluate(() => document.querySelector('.p-slide.s2 [data-sheet]').scrollIntoView());
  await page.click('.p-slide.s2 [data-sheet]');
  const ps = await page.evaluate(() => { const s = document.querySelector('.p-sheet').getBoundingClientRect(); return { w: s.width, b: Math.round(innerHeight - s.bottom), vw: innerWidth }; });
  check(Math.round(ps.w) === ps.vw && ps.b <= 1, 'phone: devotion opens as a full-width bottom sheet');
  await page.click('#pSheetClose');
  check(!(await page.$eval('#pSheetWrap', (a) => a.classList.contains('on'))), 'phone: the close button closes the sheet');
  await page.click('.p-tab[data-tab="listen"]');
  await page.waitForTimeout(150);
  await page.click('.v-listen [data-featured-audio] [data-fa="play"]');
  await page.click('#pMiniOpen');
  await page.waitForTimeout(200);
  const tx = await page.$$eval('#pFull .transcript p', (ps) => ps.map((p) => p.textContent));
  check(tx.length >= 3 && tx[0].startsWith('Today’s verse') || tx.length >= 3 && tx[0].startsWith("Today's verse"), `player: Read along shows the transcript in paragraphs (${tx.length})`);
  check(tx.some((p) => p.startsWith('Let us pray')) && tx.join(' ').endsWith('Amen.'), 'player: the prayer starts its own paragraph and nothing is lost');
  const close = await page.$eval('#pFull [data-close]', (b) => ({ l: b.getAttribute('aria-label'), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
  check(close.l === 'Close player' && close.w >= 44 && close.h >= 44, 'player: close button is labelled and at least 44px');
  check(await page.$eval('#pFull .transcript', (t) => getComputedStyle(t).overflowY === 'auto'), 'player: transcript scrolls');
  await page.keyboard.press('Escape');
  check(!(await page.$eval('#pFull', (f) => f.classList.contains('on'))), 'player: Escape closes it');
  check(await page.$eval('#app', (a) => a.classList.contains('has-mini')), 'phone: mini player appears');
  await page.click('.p-tab[data-tab="verses"]');
  check(await page.$eval('#app', (a) => a.classList.contains('has-mini')), 'phone: mini player stays when changing tabs');

  await page.click('[data-chip="Trust"]');
  check((await page.$$('#pGrid .p-tile')).length === 2, 'phone: topic filter shows 2 Trust verses');
  await page.click('#pGrid .p-tile');
  check(await page.$eval('#pStory', (s) => s.classList.contains('on')), 'phone: verse opens as a story');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: () => { window.__shareCalled = true; return Promise.resolve(); } });
  });
  const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
  await page.click('#pStory [data-save-verse]');
  const download = await dl;
  check(!!download && download.suggestedFilename().endsWith('.png'), 'phone: Save image downloads a PNG');
  check(await page.evaluate(() => window.__shareCalled !== true), 'phone: Save image does not open the share sheet');
  await page.keyboard.press('Escape');

  await page.goto(base + '#read/brave');
  await page.waitForTimeout(200);
  check(await page.$eval('#pArticle', (a) => a.classList.contains('on')), 'phone: #read/brave opens the article directly');
  await page.screenshot({ path: 'test-results/phone-article.png' });

  const night = await page.$eval('#app', (a) => a.classList.contains('night'));
  await page.click('.p-tab[data-tab="today"]');
  await page.click('.p-rings [data-mode]');
  await page.reload();
  await page.waitForSelector('#app[data-ready]');
  check((await page.$eval('#app', (a) => a.classList.contains('night'))) === !night, 'phone: day/night choice is remembered');
  await page.screenshot({ path: 'test-results/phone-today-toggled.png' });

  await page.click('.p-rings [data-calm]');
  check(await page.$eval('#app', (a) => a.classList.contains('calm')), 'phone: calm mode turns on');
  check(await page.$$eval('.wm-sway, .wm-flame, .wm-fo, .wm-fc, .wm-halo, .wm-ember', (f) => f.length > 20 && f.every((x) => getComputedStyle(x).animationName === 'none')), 'phone: calm mode keeps the wordmark flame still');

  await page.click('.p-tab[data-tab="watch"]');
  check(await page.$$eval('.p-whero[data-watch="0"], .p-wcard[data-watch]', (e) => e.length) === 7, 'Watch: a featured hero and a thumbnail card for each other reel');
  check(await page.$$eval('.p-wcard .p-wdur, .p-wcard .p-wplay', (e) => e.length) === 12, 'Watch: cards show a duration badge and a play icon');
  check(await page.$eval('#pWatchPlayer', (p) => p.hidden) && (await page.$$('#pWatchPlayer iframe, .p-reel.playing')).length === 0, 'Watch: nothing plays until a video is chosen');
  check(await page.$eval('.p-wcard .p-wthumb', (t) => getComputedStyle(t).transitionDuration.split(',').every((d) => parseFloat(d) === 0)) && await page.$eval('.p-wscene svg, .p-wscene *', (s) => getComputedStyle(s).animationName === 'none'), 'Watch: calm mode has no hover zoom or animation');
  await page.click('.p-wcard[data-watch="1"]'); await page.waitForTimeout(200);
  check(await page.evaluate(() => !document.querySelector('#pWatchPlayer').hidden && document.activeElement.id === 'pWatchClose' && document.querySelector('#pWatchClose').getAttribute('aria-label') === 'Close video'), 'Watch: a card opens the player and focuses the labelled close button');
  check(await page.$eval('#pWatchClose', (b) => { const r = b.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && getComputedStyle(b).borderRadius === '50%'; }), 'Watch: close button is round and at least 44px');
  check(await page.evaluate(() => window.LL_reel.state().story === 1 && !!document.querySelector('.p-reel.on.playing')), 'Watch: the chosen reel plays in the player');
  check(await page.$$eval('.p-reel video', (v) => v.every((x) => x.muted)), 'Watch: no video starts with sound');
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  check(await page.evaluate(() => document.querySelector('#pWatchPlayer').hidden && document.activeElement.dataset.watch === '1' && !document.querySelector('.p-reel.playing')), 'Watch: Escape closes the player, stops it and returns focus to the card');
  check(await page.evaluate(() => { const u = window.LL_ytEmbed(window.LL_ytId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')); return u.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ') && /rel=0/.test(u) && !/autoplay/.test(u); }), 'Watch: YouTube embeds use youtube-nocookie, rel=0 and no autoplay');
  check(!/<iframe/.test(await page.$eval('#pReels', (e) => e.innerHTML)), 'Watch: no embed is loaded while the player is closed');
  await page.click('.p-whero');
  await page.click('.p-reel .save');
  check(await page.$eval('.p-reel .save', (b) => b.classList.contains('saved')), 'phone: Watch Save marks a reel on this device');
  check((await page.evaluate(() => localStorage.getItem('ll.savedReels') || '')).includes('true'), 'phone: Watch Save is remembered in local storage');
  check(/^\/watch\/[a-z0-9-]+$/.test(new URL(page.url()).pathname), 'phone: an open video has its own address (/watch/<video>)');
  await page.reload();
  await page.waitForSelector('#app[data-ready]'); await page.waitForTimeout(150);
  check(!(await page.$eval('#pWatchPlayer', (p) => p.hidden)), 'phone: reloading a video address opens that video again');
  check(await page.$eval('.p-reel .save', (b) => b.classList.contains('saved')), 'phone: Watch Save stays marked after reload');
  await page.evaluate(() => window.LL_closeWatch && window.LL_closeWatch());

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check(!overflow, 'phone: no sideways scrolling');
  check(await page.evaluate(() => ['.p-orb', '.v-today .p-clouds', '#pOwl'].every((sel) => document.querySelector(sel).closest('#pFeed .p-slide.s1'))),
    'phone: the sun, clouds and owl stay in the first post');
  check(errors.length === 0, `phone: no script errors ${errors.join(' | ')}`);
  await context.close();
}

// ---------- computer ----------
{
  const { context, page, errors } = await openApp({ width: 1366, height: 820 });
  const nav = await page.$eval('.p-tabs', (n) => n.getBoundingClientRect().top);
  check(nav < 10, 'computer: menu sits at the top');
  check(await page.$eval('.p-side', (s) => getComputedStyle(s).display !== 'none'), 'computer: side panel is shown');
  check(await page.$eval('.v-today .p-sky', (k) => !!k.querySelector('.p-orb') && !!k.querySelector('.p-clouds') && !!document.querySelector('.v-today > .p-perch #pOwl')),
    'computer: the sun and clouds fill the sky; the owl perches in the page beside the welcome');
  const liveVis = await page.evaluate(() => {
    const vis = (e) => !!(e && e.getClientRects().length && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden');
    return { welcome: vis(document.querySelector('.p-welcome .p-live')), slide: vis(document.querySelector('.p-slide.s1 > .p-live')) };
  });
  check(liveVis.welcome && !liveVis.slide, 'computer: the live announcement is in the Today welcome, not repeated on the first slide');
  await page.screenshot({ path: 'test-results/computer-today.png' });
  await page.click('.p-tab[data-tab="verses"]');
  await page.waitForTimeout(150);
  const cols = await page.$eval('#pGrid', (g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
  check(cols === 4, 'computer: verses use 4 columns');
  await page.screenshot({ path: 'test-results/computer-verses.png' });
  await page.click('.p-tab[data-tab="read"]');
  await page.click('.p-card.feat');
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'test-results/computer-article.png' });

  const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  check(manifest.name === 'Salt and Light' && manifest.short_name === 'Salt and Light' && manifest.icons.length >= 3, 'app: manifest is valid');
  const sw = await page.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 4000)),
  ]));
  check(sw, 'app: offline service worker is active');
  await page.click('.p-tab[data-tab="play"]');
  await page.waitForTimeout(150);
  const deskPlay = await page.evaluate(() => {
    const stops = [...document.querySelectorAll('#pMap .p-stop')].map((e) => e.getBoundingClientRect());
    const badge = document.querySelector('.p-stores .p-play-badge').getBoundingClientRect();
    const right = stops[1];
    const fifth = stops[4];
    return {
      n: stops.length,
      sameRow: badge.top < fifth.bottom && badge.bottom > fifth.top,
      left: Math.abs(badge.left - right.left),
      inRightCol: Math.abs(badge.left - right.left) < 3,
    };
  });
  check(deskPlay.n === 5 && deskPlay.sameRow && deskPlay.inRightCol, `computer: the Play badge sits in the empty cell next to journey 5, left-aligned to the right-hand column (${deskPlay.left.toFixed(1)}px)`);
  check(errors.length === 0, `computer: no script errors ${errors.join(' | ')}`);
  await context.close();
}

// ---------- wordmark flare ----------
const flareState = (sel) => (s) => {
  const w = document.querySelector(s); const f = w.querySelector('.wm-flare'); const m = new DOMMatrix(getComputedStyle(f).transform);
  const fr = w.querySelector('.wm-flare').getBoundingClientRect(); const hr = w.querySelector('.wm-hw').getBoundingClientRect();
  const box = w.getBoundingClientRect();
  let clipped = [];
  for (let el = w.parentElement; el && el !== document.body; el = el.parentElement) {
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (/hidden|clip|auto|scroll/.test(cs.overflow + cs.overflowX + cs.overflowY) && (fr.top < r.top || fr.left < r.left || fr.right > r.right || hr.top < r.top - 1)) clipped.push(el.className || el.tagName);
    if (cs.clipPath && cs.clipPath !== 'none') { const n = (cs.clipPath.match(/-?\d+(\.\d+)?px/g) || ['0px']).map(parseFloat); if (fr.top < r.top + n[0] || hr.top < r.top + n[0]) clipped.push('clip-path ' + el.className); }
  }
  return { sy: m.d, sx: m.a, halo2: +getComputedStyle(w.querySelector('.wm-halo2')).opacity, burst: getComputedStyle(w.querySelector('.wm-e2')).animationName,
    jit: getComputedStyle(w.querySelector('.wm-jit')).animationPlayState, box: [box.x, box.y, box.width, box.height].map(Math.round).join(), flaring: w.classList.contains('flaring'), clipped };
};
{
  const { context, page, errors } = await openApp({ width: 1366, height: 820 });
  await page.evaluate(() => { window.__cls = 0; new PerformanceObserver((l) => l.getEntries().forEach((e) => { window.__cls += e.value; })).observe({ type: 'layout-shift', buffered: false }); });
  const S = '.p-brand .wm';
  const rest = await page.evaluate(flareState(), S);
  check(Math.abs(rest.sy - 1) < 0.01 && rest.halo2 === 0 && rest.burst === 'none', 'flare: candle rests at normal size');
  await page.hover('.p-brand .wm-l'); await page.waitForTimeout(450);
  const up = await page.evaluate(flareState(), S);
  check(up.sy >= 1.8 && up.sy <= 2 && up.halo2 === 1 && up.burst === 'wm-burst' && up.jit === 'running', `flare: hovering Light grows the flame ${up.sy.toFixed(2)}x, brightens the halo and lifts embers`);
  check(up.box === rest.box, 'flare: wordmark box is unchanged (no layout shift)');
  check(up.clipped.length === 0, `flare: desktop header does not clip the flame ${up.clipped.join(',')}`);
  await page.mouse.move(700, 600); await page.waitForTimeout(500);
  const down = await page.evaluate(flareState(), S);
  check(Math.abs(down.sy - 1) < 0.01 && down.halo2 === 0 && down.burst === 'none', 'flare: flame eases back when the pointer leaves');
  for (let i = 0; i < 40 && !(await page.evaluate(() => document.activeElement.classList.contains('p-brand'))); i++) await page.keyboard.press('Tab');
  await page.waitForTimeout(450);
  check((await page.evaluate(flareState(), S)).sy >= 1.8, 'flare: keyboard focus on the logo flares the candle');
  check((await page.evaluate(() => window.__cls)) === 0, 'flare: no cumulative layout shift');
  check(errors.length === 0, `flare: no script errors ${errors.join(' | ')}`);
  await context.close();
}
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  await ctx.addInitScript(() => localStorage.setItem('ll.settings.v1', JSON.stringify({ nav: { menus: { verses: 'on' } }, content: { verses: true } })));
  const page = await ctx.newPage();
  for (const tab of ['listen', 'read', 'verses', 'play']) {
    await page.goto(base + '#' + tab); await page.waitForSelector('#app[data-ready]'); await page.waitForTimeout(300);
    const S = `.v-${tab} .p-logo .wm`;
    const rest = await page.evaluate(flareState(), S);
    await page.tap(`.v-${tab} .p-logo .wm-l`); await page.waitForTimeout(450);
    const up = await page.evaluate(flareState(), S);
    check(up.flaring && up.sy >= 1.8 && up.box === rest.box && up.clipped.length === 0, `flare: tap on the ${tab} header flares the candle without clipping or shifting ${up.clipped.join(',')}`);
    await page.waitForTimeout(1500);
    const back = await page.evaluate(flareState(), S);
    check(!back.flaring && Math.abs(back.sy - 1) < 0.01, `flare: ${tab} candle eases back after about 1.5s`);
  }
  await ctx.close();
  const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 820 }, hasTouch: true, serviceWorkers: 'block' });
  await ctx2.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  const p2 = await ctx2.newPage(); await p2.goto(base + '#listen'); await p2.waitForSelector('#app[data-ready]');
  await p2.tap('.p-brand .wm-l'); await p2.waitForTimeout(400);
  check((await p2.evaluate(() => location.pathname + location.hash)) === '/' && (await p2.$eval('.p-view.on', (v) => v.dataset.view)) === 'today' && (await p2.$eval('.p-brand .wm', (w) => w.classList.contains('flaring'))), 'flare: tapping the logo link still navigates to Today');
  await ctx2.close();
}
// ---------- night owl: perched on a branch, never covered, no sideways scroll ----------
async function openNight(viewport, extra = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...extra });
  await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  await context.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('ll.theme', 'night'); sessionStorage.setItem('seeded', '1'); } });
  const page = await context.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '#today'); await page.waitForSelector('#app[data-ready]');
  return { context, page, errors };
}
const owlCheck = () => {
  const owl = document.querySelector('#pOwl'); const r = owl.getBoundingClientRect();
  const wide = innerWidth >= 900;
  const blockers = [...document.querySelectorAll(wide ? '.v-today .p-stage, .v-today .p-side > *, .p-welcome h1, .p-welcome p, .p-welcome .p-kicker, .p-welcome .p-live, .p-tabs, .p-brand' : '.s1 .verse, .s1 .p-btns, .s1 .ref, .s1 .p-kicker, .s1 > .p-live, .p-rings, .p-tabs')].filter((e) => e.offsetWidth);
  const box = (e) => { if (/^(H1|P)$/.test(e.tagName) || e.classList.contains('p-kicker')) { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); } return e.getBoundingClientRect(); };
  const hit = blockers.filter((e) => { const b = box(e); return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top; }).map((e) => e.className || e.tagName);
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height * 0.6);
  const branch = owl.parentNode.querySelector('.p-branch').getBoundingClientRect();
  const sc = document.scrollingElement; const today = document.querySelector('.v-today');
  return { w: r.width, inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, hit, onTop: !!top && owl.contains(top),
    feetOnBranch: Math.abs((r.top + r.width * 0.833) - (branch.top + branch.height * 0.3)) < r.width * 0.12,
    branchAtEdge: wide ? Math.abs(branch.right - today.clientWidth) < 2 : Math.abs(branch.left) < 2,
    hscroll: sc.scrollWidth > innerWidth + 1 || today.scrollWidth > today.clientWidth + 1, opacity: getComputedStyle(owl.parentNode).opacity,
    perchPE: getComputedStyle(owl.parentNode).pointerEvents };
};
for (const vp of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
  const { context, page, errors } = await openNight(vp);
  await page.waitForTimeout(2600);
  const o = await page.evaluate(owlCheck);
  check(o.w >= 50 && o.inView && o.opacity === '1', `owl ${vp.width}px: owl is fully visible in night mode (${Math.round(o.w)}px)`);
  check(o.hit.length === 0 && o.onTop, `owl ${vp.width}px: no card or control overlaps the owl ${o.hit.join(',')}`);
  check(o.feetOnBranch && o.branchAtEdge, `owl ${vp.width}px: owl stands on a branch that grows from the screen edge`);
  check(!o.hscroll, `owl ${vp.width}px: no horizontal scroll`);
  check(o.perchPE === 'none', `owl ${vp.width}px: the branch never blocks taps`);
  if (vp.width >= 900) {
    await page.evaluate(() => { document.querySelector('.v-today').scrollTop = 300; }); await page.waitForTimeout(100);
    const s = await page.evaluate(() => { const r = document.querySelector('#pOwl').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height * 0.6); return r.bottom < 70 || (!!e && document.querySelector('#pOwl').contains(e)); });
    check(s, `owl ${vp.width}px: scrolling never slides a card over the owl`);
    let under = [];
    for (const y of [0, 20, 40, 60, 80, 100, 120, 160, 200, 300]) {
      await page.evaluate((y) => { document.querySelector('.v-today').scrollTop = y; }, y); await page.waitForTimeout(260);
      const u = await page.evaluate(() => { const owl = document.querySelector('#pOwl'); const r = owl.getBoundingClientRect(); const vis = getComputedStyle(owl).opacity !== '0' && getComputedStyle(owl).visibility !== 'hidden';
        const bars = [...document.querySelectorAll('.p-tabs, .p-brand, header, .p-head')].filter((e) => !e.classList.contains('p-welcome') && e.offsetWidth && e.getClientRects().length);
        return vis && bars.some((e) => { const b = e.getBoundingClientRect(); return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top; }); });
      if (u) under.push(y);
    }
    check(under.length === 0, `owl ${vp.width}px: never visible under the header/nav at any scroll position ${under.join(',')}`);
  }
  check(errors.length === 0, `owl ${vp.width}px: no script errors ${errors.join(' | ')}`);
  await context.close();
}
{
  // Fly-in plays when night starts, not on navigation; calm and reduced motion keep it perched and still.
  const { context, page } = await openNight({ width: 1280, height: 800 });
  check(await page.$eval('#pOwl', (o) => o.classList.contains('fly') && getComputedStyle(o).animationName === 'owlflyx'), 'owl: flies in when the app opens at night');
  await page.waitForTimeout(2300);
  check(await page.$eval('#pOwl', (o) => !o.classList.contains('fly')), 'owl: lands and settles on the branch');
  await page.click('.p-tab[data-tab="listen"]'); await page.click('.p-tab[data-tab="today"]'); await page.waitForTimeout(50);
  check(await page.$eval('#pOwl', (o) => !o.classList.contains('fly')), 'owl: does not fly again on page navigation');
  await page.evaluate(() => document.querySelector('[data-mode]').click()); await page.waitForTimeout(100);
  check(await page.$eval('#app', (a) => !a.classList.contains('night')), 'owl: day mode hides it');
  await page.evaluate(() => document.querySelector('[data-mode]').click()); await page.waitForTimeout(80);
  check(await page.$eval('#pOwl', (o) => o.classList.contains('fly')), 'owl: flies in again when night mode is switched on');
  check(await page.$eval('#pOwl .lid', (l) => getComputedStyle(l).animationName === 'blink') && await page.$eval('#pOwl .head', (h) => getComputedStyle(h).animationName === 'owlhead'), 'owl: idles with a blink and head tilt');
  await context.close();
  const c2 = await openNight({ width: 390, height: 844 }, { reducedMotion: 'reduce' });
  await c2.page.waitForTimeout(150);
  const still = await c2.page.evaluate(() => { const o = document.querySelector('#pOwl'); return [o, o.querySelector('svg'), ...o.querySelectorAll('.wing, .head, .lid, .pupil')].every((e) => getComputedStyle(e).animationName === 'none') && document.getElementById('app').classList.contains('calm'); });
  check(still, 'owl: calm mode / reduced motion keeps the owl perched and still');
  const o2 = await c2.page.evaluate(owlCheck);
  check(o2.inView && o2.hit.length === 0, 'owl: perched in place straight away in calm mode');
  await c2.context.close();
}
// ---------- TEST-ONLY series fixture (never shipped): 3 episodes of a made-up series + dated built-ins ----------
const seriesStub = shippedContent
  .replace("  reels: [\n", "  reels: [\n" +
    "    { title: 'The lamp is lit', series: 'Test Series: Little Lamp', episode: 1, date: '2026-02-01', len: '0:20', bg: '#e46a4c', kind: 'robe', src: '', caption: 'Fixture episode one caption for tests.' },\n" +
    "    { title: 'Oil for the lamp', series: 'Test Series: Little Lamp', episode: 2, date: '2026-07-01', len: '0:15', bg: '#3d7fc4', kind: 'rain', src: '', caption: 'Fixture episode two caption.', series_description: 'Fixture series description used only in tests.' },\n" +
    "    { title: 'Light for the path', series: 'Test Series: Little Lamp', episode: 3, date: '2026-03-01', len: '0:10', bg: '#1f3a6e', kind: 'sea', src: '', caption: 'Fixture episode three caption.' },\n")
  .replace("{ title: 'Why Jonathan gave David his robe',", "{ date: '2026-04-01', title: 'Why Jonathan gave David his robe',")
  .replace("{ title: 'Noah kept building',", "{ date: '2026-05-01', title: 'Noah kept building',").replace("{ title: 'Jonah and the second chance',", "{ date: '2026-06-01', title: 'Jonah and the second chance',")
  .replace("date: '2026-10-18T12:00:00+08:00',", "date: '2026-01-15',").replace("date: '2026-10-18T21:00:00+08:00',", "date: '2026-01-16',").replace("date: '2026-10-19T19:00:00+08:00',", "date: '2026-01-17',").replace("date: '2026-10-24T19:00:00+08:00',", "date: '2026-01-18',");  // keep the fixture series newest
// ---------- frosted glass cards: fallback exists, text keeps AA contrast over the real sky ----------
{
  const css = await (await fetch(base + 'css/app.css')).text();
  check(/@supports\s+not\s*\(\(backdrop-filter/.test(css) && /-webkit-backdrop-filter:\s*blur/.test(css), 'glass: -webkit- prefix and an @supports not (backdrop-filter) solid fallback exist');
  check(!/@keyframes[^}]*\{[^@]*backdrop-filter/.test(css), 'glass: no animated filters');
  for (const [theme, vp, hash, sel, setup, fixture] of [['day', { width: 1440, height: 900 }, '#today', '.v-today .p-slide, .p-sidecard'], ['night', { width: 1440, height: 900 }, '#today', '.v-today .p-slide, .p-sidecard'], ['phone day', { width: 390, height: 844 }, '#read', '#pCards .p-card, .p-now'], ['phone night', { width: 390, height: 844 }, '#read', '#pCards .p-card'], ...[1024, 1280, 1440].flatMap((w) => [['desk ' + w + ' read day', { width: w, height: 900 }, '#read', '#pCards .p-card'], ['desk ' + w + ' read night', { width: w, height: 900 }, '#read', '#pCards .p-card']]),
    ...['day', 'night'].flatMap((t) => [
      [`desktop ${t} nav`, { width: 1440, height: 900 }, '#listen', '.p-tabs', async (pg) => { await pg.evaluate(() => { const v = document.querySelector('.v-listen'); if (v) v.scrollTop = 200; }); }],
      [`phone ${t} listen bars`, { width: 390, height: 844 }, '#listen', '.v-listen .p-head, .p-tabs, .p-list .p-row, .p-mini', async (pg) => { await pg.click('.v-listen [data-featured-audio] [data-fa="play"]'); await pg.waitForTimeout(300); await pg.evaluate(() => { const v = document.querySelector('.v-listen'); if (v) v.scrollTop = 120; }); }],
      [`phone ${t} player`, { width: 390, height: 844 }, '#listen', '.p-full.on', async (pg) => { await pg.click('.v-listen [data-featured-audio] [data-fa="play"]'); await pg.waitForTimeout(300); await pg.click('#pMiniOpen'); await pg.waitForTimeout(700); }],
      [`desktop ${t} watch`, { width: 1440, height: 900 }, '#watch', '.p-whero, .p-wcard', async () => {}],
      [`desktop ${t} today filters`, { width: 1440, height: 900 }, '#today', '.p-filter', async () => {}],
      [`phone ${t} watch filters`, { width: 390, height: 844 }, '#watch', '.p-filter', async () => {}],
      [`phone ${t} watch`, { width: 390, height: 844 }, '#watch', '.p-whero, .p-wcard', async () => {}],
      [`phone ${t} series (test data)`, { width: 390, height: 844 }, '#watch', '.p-series-in', async (pg) => { await pg.click('.p-whero[data-series]'); await pg.waitForTimeout(500); }, true],
      [`desktop ${t} series cards (test data)`, { width: 1440, height: 900 }, '#watch', '.p-whero, .p-wcard', async () => {}, true],
      [`phone ${t} sheet`, { width: 390, height: 844 }, '#today', '.p-sheet', async (pg) => { await pg.locator('[data-sheet]:visible').first().click(); await pg.waitForTimeout(700); }],
    ])]) {
    const surface = !!setup;
    const context = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
    await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
    if (fixture) await context.route('**/js/content.js', (r) => r.fulfill({ contentType: 'text/javascript', body: seriesStub }));
    await context.addInitScript((t) => { localStorage.setItem('ll.theme', /night/.test(t) ? 'night' : 'day'); localStorage.setItem('ll.calm', '1'); localStorage.setItem('ll.settings.v1', JSON.stringify({ content: { verses: true } })); }, theme);
    const page = await context.newPage();
    await page.goto(base + hash); await page.waitForSelector('#app[data-ready]'); await page.waitForTimeout(800);
    if (setup) { await setup(page); await page.evaluate(() => document.querySelectorAll('.p-toast').forEach((t) => t.remove())); await page.waitForTimeout(200); }
    const cards = await page.$$(sel);
    check(cards.length >= (surface ? 1 : 3) && await page.$eval(sel.split(',')[0], (c) => /blur/.test(getComputedStyle(c).backdropFilter || getComputedStyle(c).webkitBackdropFilter)), `glass ${theme}: cards are frosted (backdrop blur)`);
    let worst = { r: 99, name: '' };
    for (const card of cards) {
      const box = await card.boundingBox(); if (!box || box.x >= vp.width || box.y >= vp.height - 20 || (!surface && (box.y + 60 > vp.height || box.height < 60)) || box.height < 20 || (surface && (box.x < 0 || box.x + box.width > vp.width + 1))) continue;
      // Text elements (not buttons) and their own colours; then hide the content and sample what is behind each one.
      const info = await card.evaluate((c, surface) => {
        const cr = c.getBoundingClientRect();
        const texts = [...c.querySelectorAll(surface ? 'h1, h2, h3, h4, p, b, span, small, .p-kicker, label, .p-filter button' : '.p-kicker, .big, p, b, .verse, .ref, span, small')].filter((e) => (surface ? !e.closest('.p-btn, .p-mini button, .p-full button') && !e.children.length : !e.closest('.p-btn, button')) && e.textContent.trim() && e.getClientRects().length)
          .map((e) => { let r = e.getBoundingClientRect(); if (e.matches('button, .p-wdur')) { const g = document.createRange(); g.selectNodeContents(e); r = g.getBoundingClientRect(); } const cs = getComputedStyle(e); let op = 1; for (let x = e; x && x !== c.parentElement; x = x.parentElement) op *= +getComputedStyle(x).opacity; return { sel: e.tagName + '.' + e.className, x: r.left - cr.left, y: r.top - cr.top, w: r.width, h: r.height, color: cs.color, op }; });
        (surface ? c.querySelectorAll('*') : c.querySelectorAll('*')).forEach((e) => { e.dataset.vis = e.style.visibility;
          if (!c.matches('.p-whero, .p-wcard, .p-filter, .p-series-in') || ((e.matches('svg, .p-wplay') || e.closest('.p-wplay')) && !e.closest('.p-wscene'))) { e.style.visibility = 'hidden'; return; }
          e.dataset.col = e.style.cssText; e.style.setProperty('color', 'transparent', 'important'); e.style.setProperty('-webkit-text-fill-color', 'transparent', 'important'); e.style.setProperty('text-shadow', 'none', 'important'); e.style.setProperty('transition', 'none', 'important'); });
        return { texts, name: c.className };
      }, surface);
      const clip = { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, vp.height - box.y) };
      const png = (await page.screenshot({ clip })).toString('base64');
      await card.evaluate((c) => c.querySelectorAll('*').forEach((e) => { e.style.visibility = e.dataset.vis || ''; if (e.dataset.col != null) { e.style.cssText = e.dataset.col; delete e.dataset.col; } }));
      const r = await page.evaluate(async ({ png, texts }) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + png; await img.decode();
        const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
        const lum = (c) => { const v = c.map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
        let min = 99;
        for (const t of texts) {
          const w = Math.max(1, Math.floor(t.w)), h = Math.max(1, Math.floor(t.h)); if (t.y + h > cv.height) continue;
          const d = g.getImageData(Math.floor(t.x), Math.floor(t.y), w, h).data;
          const tc = t.color.match(/\d+(\.\d+)?/g).map(Number); const a = (tc[3] ?? 1) * t.op;
          for (let i = 0; i < d.length; i += 4 * 2) { const bg = [d[i], d[i + 1], d[i + 2]]; const tx = tc.slice(0, 3).map((v, k) => v * a + bg[k] * (1 - a)); const A = lum(tx), B = lum(bg); const q = (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05); if (q < min) self.__w = t.sel + ' ' + t.color; min = Math.min(min, (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05)); }
        }
        return min && (self.__last = self.__w, min);
      }, { png, texts: info.texts });
      if (r < worst.r) worst = { r, name: info.name + ' / ' + await page.evaluate(() => self.__last) };
      check(r >= 4.5, `glass ${theme}: "${info.name}" text vs the busiest pixel behind it ${r.toFixed(2)}:1 (AA 4.5)`);
    }
    console.log(`     glass ${theme}: worst card ${worst.name} ${worst.r.toFixed(2)}:1`);
    await context.close();
  }
}
// ---------- reel redesign: story progress, floating glass actions, caption sheet, AA on every reel's art ----------
{
  const css = await (await fetch(base + 'css/app.css')).text();
  const kf = (n) => (css.match(new RegExp('@keyframes ' + n + '\\s*\\{([^@]*?)\\}\\s*\\}')) || [, ''])[1];
  check(['kenburns', 'rflash', 'grow', 'up'].every((n) => kf(n) && !/(^|[;{\s])(?!transform|opacity)[a-z-]+\s*:/.test(kf(n).replace(/(from|to|\d+%)\s*\{/g, ''))), 'reel: only transform and opacity animate');
  for (const [theme, vp] of [['day', { width: 390, height: 844 }], ['night', { width: 390, height: 844 }], ['day', { width: 1440, height: 900 }], ['night', { width: 1440, height: 900 }]]) {
    const tag = `${theme} ${vp.width}px`;
    const context = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
    await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
    await context.addInitScript((t) => { localStorage.setItem('ll.theme', t); }, theme);
    const page = await context.newPage();
    await page.goto(base + '#watch'); await page.waitForSelector('#app[data-ready]');
    await page.click('.p-whero'); await page.waitForTimeout(300);
    const n = await page.evaluate(() => window.LL_CONTENT.reels.length);
    if (theme === 'day') {
      check(await page.$$eval('.p-reel', (rs) => rs.length === 1 && rs[0].querySelectorAll('.p-rsegs i').length === 1 && rs[0].querySelector('.p-rsegs i').classList.contains('cur')), `reel ${tag}: a 1-part story has one progress segment`);
      check(await page.$eval('.p-reel .p-rchip', (e) => /^Reel · \d+:\d\d$/.test(e.textContent)), `reel ${tag}: "Reel · 0:48" chip`);
      check(await page.$eval('.p-reel .p-rtitle', (e) => getComputedStyle(e).fontWeight === '800' && /Bricolage/.test(getComputedStyle(e).fontFamily)), `reel ${tag}: bold display title (self-hosted Bricolage 800)`);
      check(await page.$$eval('.p-reel .side', (s) => s.every((x) => [...x.querySelectorAll('.p-ract span')].map((e) => e.textContent).join() === 'Love,Save,Share,Caption')), `reel ${tag}: Love, Save, Share and the CC caption button when no devotion or audio is linked`);
      check(await page.$eval('.p-reel .p-ract svg', (s) => { const r = s.getBoundingClientRect(); return r.width >= 44 && getComputedStyle(s).borderRadius === '50%'; }), `reel ${tag}: round action buttons at least 44px`);
      check(!/\blikes?\b|\bcomments?\b/i.test(await page.$eval('#pReels', (e) => e.textContent)), `reel ${tag}: no like counts or comments`);
      check(await page.$eval('.p-reel .p-rkb', (e) => getComputedStyle(e).animationName === 'kenburns'), `reel ${tag}: slow Ken Burns on the art while playing`);
      await page.click('.p-reel.playing .z-mid'); await page.waitForTimeout(350);
      await page.waitForFunction(() => { const r = document.querySelector('.p-reel.userpaused'); return r && getComputedStyle(r.querySelector('.paused')).opacity === '1'; }, null, { timeout: 3000 }).catch(() => {});
      check(await page.$eval('.p-reel.userpaused', (r) => getComputedStyle(r.querySelector('.paused')).opacity === '1'), `reel ${tag}: tap pauses, shows the play indicator and stops the progress bar`);
      await page.click('.p-reel.userpaused .z-mid'); await page.waitForTimeout(100);
      await page.click('.p-reel .more'); await page.waitForTimeout(200);
      check(await page.evaluate(() => !document.querySelector('#pReelSheet').hidden && document.activeElement.classList.contains('p-rsheet-x') && document.querySelector('#pReelSheet p').textContent.length > 40), `reel ${tag}: "more" opens the caption sheet and focuses its close button`);
      await page.keyboard.press('Escape'); await page.waitForTimeout(100);
      check(await page.evaluate(() => document.querySelector('#pReelSheet').hidden && !document.querySelector('#pWatchPlayer').hidden && document.activeElement.classList.contains('more')), `reel ${tag}: Escape closes the sheet first and returns focus to "more"`);
    }
    let worst = { r: 99, w: '' };
    for (let i = 0; i < n; i++) {
      await page.evaluate((i) => window.LL_reel.open(i), i); await page.waitForTimeout(300);
      const reel = await page.$('.p-reel.on');
      const box = await reel.boundingBox();
      // AA is required at full opacity: wake the resting video overlay/controls first (they rest at 60%/40% while playing).
      await page.evaluate(() => document.querySelector('#pReels').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))); await page.waitForTimeout(450);
      const texts = await reel.evaluate((c) => { const cr = c.getBoundingClientRect();
        const t = [...c.querySelectorAll('.p-rtitle, .cap p, .p-rchip, .p-ract span')].map((e) => { const r = e.getBoundingClientRect(); return { sel: e.className || e.tagName, x: r.left - cr.left, y: r.top - cr.top, w: r.width, h: r.height, color: getComputedStyle(e).color }; });
        c.querySelectorAll('.p-rtitle, .cap p, .p-rchip, .p-ract span').forEach((e) => { e.dataset.css = e.style.cssText; e.style.setProperty('color', 'transparent', 'important'); e.style.setProperty('text-shadow', 'none', 'important'); e.style.setProperty('text-decoration-color', 'transparent', 'important'); });
        c.querySelectorAll('.p-rkb, .p-rkb *').forEach((e) => e.style.setProperty('animation-play-state', 'paused', 'important'));
        return t; });
      const png = (await page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, vp.height - box.y) } })).toString('base64');
      await reel.evaluate((c) => c.querySelectorAll('[data-css]').forEach((e) => { e.style.cssText = e.dataset.css; delete e.dataset.css; }));
      const r = await page.evaluate(async ({ png, texts }) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + png; await img.decode();
        const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
        const lum = (c) => { const v = c.map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
        let min = 99, w = '';
        for (const t of texts) { const ww = Math.max(1, Math.floor(t.w)), h = Math.max(1, Math.floor(t.h)); if (t.y + h > cv.height || t.w < 1) continue;
          const d = g.getImageData(Math.floor(t.x), Math.floor(t.y), ww, h).data; const tc = t.color.match(/\d+(\.\d+)?/g).map(Number).slice(0, 3);
          for (let k = 0; k < d.length; k += 8) { const A = lum(tc), B = lum([d[k], d[k + 1], d[k + 2]]); const q = (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05); if (q < min) { min = q; w = t.sel; } } }
        return { min, w };
      }, { png, texts });
      if (r.min < worst.r) worst = { r: r.min, w: `reel ${i} ${r.w}` };
      check(r.min >= 4.5, `reel ${tag}: reel ${i} text vs the busiest art pixel behind it ${r.min.toFixed(2)}:1 (AA 4.5) ${r.w}`);
    }
    console.log(`     reel ${tag}: worst ${worst.w} ${worst.r.toFixed(2)}:1`);
    await context.close();
  }
  // calm mode: no Ken Burns, no indicator motion
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  const page = await context.newPage(); await page.goto(base + '#watch'); await page.waitForSelector('#app[data-ready]'); await page.click('.p-whero'); await page.waitForTimeout(200);
  check(await page.$eval('.p-reel.playing .p-rkb', (e) => getComputedStyle(e).animationName === 'none'), 'reel: reduced motion turns the Ken Burns move off');
  await page.evaluate(() => document.querySelector('#app').classList.add('calm'));
  check(await page.$eval('.p-reel.playing .p-rkb', (e) => getComputedStyle(e).animationName === 'none'), 'reel: calm mode turns the Ken Burns move off');
  await context.close();
}
// ---------- series and episodes (TEST-ONLY fixture data): Watch shelves, series sheet, one bar per episode, end screen ----------
{
  const open = async (vp, hash = '#watch', stub = true) => {
    const context = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
    await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
    if (stub) await context.route('**/js/content.js', (r) => r.fulfill({ contentType: 'text/javascript', body: seriesStub }));
    const page = await context.newPage(); await page.goto(base + hash); await page.waitForSelector('#app[data-ready]');
    return { context, page };
  };
  const st = (page) => page.evaluate(() => window.LL_reel.state());
  const segs = (page) => page.$eval('.p-reel.on', (r) => [...r.querySelectorAll('.p-rsegs i')].map((i) => i.className || '-').join(','));
  const watched = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('ll.watched') || '{}'));
  check(seriesStub.includes('Test Series: Little Lamp'), 'series: test fixture applied (test data only)');
  const { context, page } = await open({ width: 1440, height: 900 });
  const u = await page.evaluate(() => window.LL_series.units());
  check(u.length === 8 && u.filter((x) => x.series).length === 1 && u.find((x) => x.series).eps.length === 3, 'series: 3 episodes group into one series; the 7 built-ins stay standalone');
  check(await page.$eval('.p-whero', (h) => h.dataset.series === 'Test Series: Little Lamp' && /Series · 3 episodes/.test(h.textContent)), 'Watch: the hero is the newest series (sorted by its newest episode) with its episode count');
  check(await page.$$eval('#pWatchGal [data-watch], #pWatchGal [data-series]', (b) => b.length) === 8, 'Watch: one cover per series plus standalone cards (no card per episode)');
  check(!/\blikes?\b|\bcomments?\b/i.test(await page.$eval('#pWatchGal', (e) => e.textContent)), 'Watch: no like counts or comments');
  await page.click('.p-whero');
  await page.waitForTimeout(400);
  check(await page.evaluate(() => { const s = document.querySelector('#pSeries'); return !s.hidden && document.activeElement.classList.contains('p-series-x') && document.activeElement.getAttribute('aria-label') === 'Close series' && s.getAttribute('role') === 'dialog'; }), 'series sheet: opens as a dialog and focuses the labelled close button');
  check(await page.$eval('#pSeries', (s) => s.querySelector('h2').textContent === 'Test Series: Little Lamp' && /Fixture series description/.test(s.textContent) && !!s.querySelector('.p-series-cover .p-wthumb')), 'series sheet: cover (first episode art), title and description (series_description)');
  check(await page.$$eval('#pSeries .p-ep', (b) => b.map((x) => x.querySelector('b').textContent).join('|')) === 'Ep 1 · The lamp is lit|Ep 2 · Oil for the lamp|Ep 3 · Light for the path', 'series sheet: episodes listed in episode order as "Ep 1 · title"');
  check(await page.$eval('#pSeries .p-ep small', (s) => s.textContent === '0:20') && await page.$eval('#pSeries .p-series-play', (b) => /Play · Ep 1/.test(b.textContent)), 'series sheet: durations and "Play · Ep 1"');
  await page.click('#pSeries .p-ep[data-story="0"]'); await page.waitForTimeout(300);
  check((await st(page)).story === 0 && (await segs(page)) === 'cur' && await page.$eval('.p-reel.on .p-rseries', (e) => /Test Series: Little Lamp · Episode 1/.test(e.textContent)), 'episode: plays alone with ONE progress bar and shows its series and episode');
  const zone = async (cls) => { const b = await page.$(`.p-reel.on .${cls}`); const r = await b.boundingBox(); await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); await page.waitForTimeout(250); };
  check(await page.$eval('.p-reel.on .p-rzones', (z) => { const [a, b, c] = [...z.children].map((x) => x.getBoundingClientRect().width); return Math.abs(a - b) < 2 && Math.abs(b - c) < 2; }), 'episode: three equal tap zones');
  await page.waitForTimeout(1000);
  check((await st(page)).t > 0.5 && await page.$eval('.p-reel.on .p-rsegs i.cur b', (b) => /scaleX\(0\.0[1-9]/.test(b.style.transform)), 'episode: the bar fills with playback (part length fallback 0:20)');
  await page.evaluate(() => window.LL_reel.seek(5)); await zone('z-prev'); check((await st(page)).t < 1, 'episode: left third past 3s restarts');
  await zone('z-mid'); check(!(await st(page)).playing, 'episode: centre tap pauses'); const tp = (await st(page)).t; await page.waitForTimeout(400); check(Math.abs((await st(page)).t - tp) < 0.01, 'episode: the bar stops while paused');
  await zone('z-mid'); check((await st(page)).playing, 'episode: centre tap resumes');
  const mid = await (await page.$('.p-reel.on .z-mid')).boundingBox();
  await page.mouse.move(mid.x + mid.width / 2, mid.y + mid.height / 2); await page.mouse.down(); await page.waitForTimeout(600);
  check(!(await st(page)).playing, 'episode: press and hold pauses'); await page.mouse.up(); await page.waitForTimeout(150);
  check((await st(page)).playing && !(await st(page)).ended, 'episode: letting go resumes');
  await page.keyboard.press('Space'); check(!(await st(page)).playing, 'episode: Space pauses'); await page.keyboard.press('Space');
  for (const sel of ['.save', '.share', '.more']) {
    await page.click(`.p-reel.on ${sel}`); await page.waitForTimeout(200);
    const a = await st(page); check(a.playing && !a.ended && a.story === 0, `episode: tapping ${sel.slice(1)} never navigates or pauses`);
    if (sel === '.more') await page.click('#pReelSheet .p-rsheet-x');
    if (sel === '.save') await page.click('.p-reel.on .save');
  }
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(200);
  check((await st(page)).ended && !(await watched(page))['reel:the-lamp-is-lit'], 'episode: Right arrow skips to the end screen without counting it as watched');
  check(await page.$eval('.p-reel.on .p-rend', (e) => !e.hidden && /Next episode/.test(e.textContent) && /Ep 2 · Oil for the lamp/.test(e.textContent) && /Watch again/.test(e.textContent) && !e.querySelector('[data-story="3"], [data-story="4"], [data-story="5"]')), 'end screen: offers the next episode and Watch again, nothing unrelated');
  await page.click('.p-reel.on .p-ragain'); await page.waitForTimeout(200);
  check(!(await st(page)).ended && (await st(page)).t < 1, 'end screen: Watch again restarts the episode');
  await page.evaluate(() => window.LL_reel.seek(window.LL_reel.state().dur - 0.2)); await page.waitForTimeout(700);
  check((await st(page)).ended && (await watched(page))['reel:the-lamp-is-lit'] === 1 && await page.evaluate(() => document.activeElement.classList.contains('p-rnextep')), 'episode: finishing marks it watched (localStorage, per episode) and focuses Next episode');
  await page.waitForTimeout(900); check((await st(page)).story === 0, 'end screen: no automatic jump to the next episode');
  await page.click('.p-reel.on .p-rnextep'); await page.waitForTimeout(250);
  check((await st(page)).story === 1 && (await segs(page)) === 'cur', 'end screen: Next episode plays episode 2 with its own single bar');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  check(await page.evaluate(() => !document.querySelector('#pSeries').hidden && document.querySelector('#pSeries .p-ep[data-story="0"]').classList.contains('watched') && !!document.querySelector('#pSeries .p-ep[data-story="0"] .p-ep-tick') && /Continue · Ep 2/.test(document.querySelector('#pSeries .p-series-play').textContent)), 'series sheet: watched tick on Ep 1 and "Continue · Ep 2" from the first unwatched episode');
  for (const k of [1, 2]) { await page.click(`#pSeries .p-ep[data-story="${k}"]`); await page.waitForTimeout(250); await page.evaluate(() => window.LL_reel.seek(window.LL_reel.state().dur - 0.2)); await page.waitForTimeout(700); if (k === 1) await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  check(await page.$eval('.p-reel.on .p-rend', (e) => !/Next episode/.test(e.textContent) && !!e.querySelector('.p-rback') && e.querySelectorAll('.p-rnexts .p-rnext').length === 2 && [...e.querySelectorAll('.p-rnexts .p-rnext')].every((b) => +b.dataset.story >= 3)), 'end screen: after the last episode, Back to series and up to 2 other unwatched items');
  await page.click('.p-reel.on .p-rback'); await page.waitForTimeout(300);
  check(await page.evaluate(() => document.querySelector('#pWatchPlayer').hidden && !document.querySelector('#pSeries').hidden && /Watched/.test(document.querySelector('#pSeries .p-kicker').textContent)), 'end screen: Back to series reopens the series; all episodes done counts the series as watched');
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  check(await page.evaluate(() => document.querySelector('#pSeries').hidden && document.activeElement.dataset.series === 'Test Series: Little Lamp'), 'series sheet: Escape closes it and returns focus to the series card');
  check(await page.evaluate(() => { const els = [...document.querySelectorAll('#pWatchGal [data-watch], #pWatchGal [data-series]')]; const last = els[els.length - 1]; return last.dataset.series === 'Test Series: Little Lamp' && last.classList.contains('watched') && /3 episodes/.test(last.textContent) && /Watched/.test(last.textContent); }), 'Watch: a watched series moves to the end with its "3 episodes" badge and a Watched tick');
  await page.click('[data-clear-watched]'); await page.waitForTimeout(150);
  check(await page.evaluate(() => document.querySelector('.p-whero').dataset.series === 'Test Series: Little Lamp' && localStorage.getItem('ll.watched') === '{}'), 'Watch: Clear watched resets');
  await page.click('.p-filter[data-fpage="watch"] [data-fsort="old"]'); await page.waitForTimeout(150);
  check(await page.evaluate(() => { const els = [...document.querySelectorAll('#pWatchGal [data-watch], #pWatchGal [data-series]')]; return document.querySelector('.p-whero').dataset.watch === '6' && els[els.length - 1].dataset.series === 'Test Series: Little Lamp'; }), 'filters: Oldest sorts series by their newest episode (Jul) after older standalone reels');
  await page.reload(); await page.waitForSelector('#app[data-ready]');
  check(await page.evaluate(() => JSON.parse(sessionStorage.getItem('ll.filters')).watch.sort === 'old'), 'filters: the Watch sort persists in sessionStorage');
  await page.click('.p-filter[data-fpage="watch"] [data-fsort="new"]');
  await context.close();
  // Shipped content: the 3 built-ins stay standalone; a reel from Today plays with one bar.
  const t = await open({ width: 1440, height: 900 }, '#today', false);
  check(await t.page.evaluate(() => window.LL_series.units().every((x) => !x.series && x.eps.length === 1)), 'shipped content: the 3 built-ins stay standalone (no series data)');
  await t.page.click('[data-reel]'); await t.page.waitForTimeout(300);
  check((await segs(t.page)) === 'cur', 'story: a reel opened from Today shows one segment');
  await t.page.evaluate(() => window.LL_reel.seek(window.LL_reel.state().dur - 0.2)); await t.page.waitForTimeout(700);
  check((await st(t.page)).ended && !(await t.page.$('.p-reel.on .p-rback')), 'story: a standalone reel ends on the end screen (no Back to series)');
  await t.context.close();
  // Filters on Today stay as before.
  {
    const f = await open({ width: 1440, height: 900 }, '#today', false);
    const chips = await f.page.$$eval('.p-filter[data-fpage="today"] .p-fchip', (c) => c.map((x) => x.textContent).join(','));
    check(chips === 'All,Devotion,Reel,Audio,Game', `filters Today: chips from existing card kinds (${chips})`);
    await f.page.click('.p-filter[data-fpage="today"] [data-ftype="Reel"]'); await f.page.waitForTimeout(150);
    check(await f.page.evaluate(() => { const vis = [...document.querySelectorAll('#pFeed .p-slide')].filter((s) => s.offsetParent); return vis.length >= 1 && vis.every((s) => s.classList.contains('s3')); }), 'filters Today: the Reel chip shows only reel cards');
    await f.page.keyboard.press('Shift+Tab'); await f.page.keyboard.press('Shift+Tab'); await f.page.keyboard.press('Enter'); await f.page.waitForTimeout(150);
    check(await f.page.evaluate(() => JSON.parse(sessionStorage.getItem('ll.filters')).today.type === 'All' && document.activeElement.dataset.ftype === 'All'), 'filters: chips work from the keyboard');
    const rows = await f.page.$$eval('.v-listen button.p-row[data-ep]', (r) => r.length);
    check(rows > 2 || (await f.page.$$('.p-filter[data-fpage="listen"]')).length === 0, `filters: hidden on a page with ${rows} item(s)`);
    await f.page.evaluate(() => document.querySelector('#app').classList.add('calm'));
    check(await f.page.$eval('.p-filter button', (b) => parseFloat(getComputedStyle(b).transitionDuration) === 0), 'filters: no transitions in calm mode');
    await f.context.close();
  }
  // Phone swipe left on an episode goes to its end screen.
  const ph = await open({ width: 390, height: 844 });
  await ph.page.click('.p-whero'); await ph.page.waitForTimeout(400); await ph.page.click('#pSeries .p-series-play'); await ph.page.waitForTimeout(300);
  await ph.page.mouse.move(300, 400); await ph.page.mouse.down(); await ph.page.mouse.move(120, 410, { steps: 5 }); await ph.page.mouse.up(); await ph.page.waitForTimeout(250);
  check((await st(ph.page)).ended, 'episode: swiping left skips to the end screen');
  await ph.context.close();
}
// ---------- verses switched off by default (site setting 'content') ----------
for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  const context = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
  await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  const page = await context.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '#today'); await page.waitForSelector('#app[data-ready]');
  const r = await page.evaluate(() => {
    const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const slides = [...document.querySelectorAll('#pFeed .p-slide')].filter(vis);
    const feed = document.getElementById('pFeed').getBoundingClientRect();
    const first = slides.filter((s) => Math.abs(s.getBoundingClientRect().top - slides[0].getBoundingClientRect().top) < 2);
    const rowRight = Math.max(...first.map((s) => s.getBoundingClientRect().right));
    return {
      verseText: [...document.querySelectorAll('#pFeed .verse, #pFeed .ref')].filter(vis).length,
      buttons: document.querySelectorAll('[data-save-verse], [data-open-verse], #pFeed [data-go="verses"]').length - document.querySelectorAll('.v-verses [data-save-verse], .v-verses [data-open-verse]').length,
      navVerses: vis(document.querySelector(innerWidth >= 900 ? '.p-tab[data-tab="verses"]' : '.p-ring[data-go="verses"]')),
      hello: vis(document.querySelector('.p-hello')), welcome: vis(document.querySelector('.p-welcome')),
      firstTopGap: slides[0].getBoundingClientRect().top - feed.top, rowGap: feed.right - rowRight,
      devotionQuote: (window.LL_CONTENT.devotions || []).some((d) => /“|"/.test(JSON.stringify(d))),
    };
  });
  const tag = vp.width >= 900 ? 'desktop' : 'phone';
  check(r.verseText === 0 && r.buttons === 0, `verses off ${tag}: no verse cards, More verses or Save image on Today`);
  check(!r.navVerses, `verses off ${tag}: the Verses menu entry is hidden by default (Studio > Menus can show it)`);
  check(tag === 'desktop' ? (r.welcome && !r.hello && r.firstTopGap < 2 && r.rowGap < 2) : r.hello, `verses off ${tag}: Today still opens with a welcome and the cards close up (gap ${Math.round(r.firstTopGap)}/${Math.round(r.rowGap)}px)`);
  check(r.devotionQuote, `verses off ${tag}: Bible quotes inside devotions are kept`);
  // Owner switches them back on: everything returns, nothing was deleted.
  await page.evaluate(() => localStorage.setItem('ll.settings.v1', JSON.stringify({ content: { verses: true } })));
  await page.reload(); await page.waitForSelector('#app[data-ready]');
  check(await page.evaluate(() => !document.getElementById('app').classList.contains('no-verses') && [...document.querySelectorAll('#pFeed .verse')].some((e) => e.getClientRects().length) && !!document.querySelector('#pFeed [data-save-verse]')), `verses on ${tag}: switching the setting on brings the verse cards back`);
  check(errors.length === 0, `verses ${tag}: no script errors ${errors.join(' | ')}`);
  await context.close();
}
// Layout and motion regressions at the smallest phone and desktop breakpoints.
for (const viewport of [{ width: 320, height: 568 }, { width: 900, height: 650 }, { width: 1024, height: 768 }]) {
  const { context, page } = await openApp(viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // The app reacts to the media change through a listener; wait for it rather than a fixed delay (slow CI runners).
  await page.waitForFunction(() => document.getElementById('app').classList.contains('calm'), null, { timeout: 3000 }).catch(() => {});
  check(await page.$eval('#app', (a) => a.classList.contains('calm')), `${viewport.width}px: system reduced motion enables Calm mode`);
  check(await page.$$eval('.wm-sway, .wm-flame, .wm-fo, .wm-fc, .wm-halo, .wm-ember', (f) => f.length > 20 && f.every((x) => getComputedStyle(x).animationName === 'none')), `${viewport.width}px: reduced motion keeps the wordmark flame still`);
  const calmFlare = await page.evaluate(() => { document.querySelectorAll('.wm').forEach((w) => w.classList.add('flaring')); return [...document.querySelectorAll('.wm')].map((w) => [getComputedStyle(w.querySelector('.wm-flare')).transform, getComputedStyle(w.querySelector('.wm-hw')).transform, getComputedStyle(w.querySelector('.wm-halo2')).opacity, getComputedStyle(w.querySelector('.wm-e2')).animationName, getComputedStyle(w.querySelector('.wm-jit')).animationName]); });
  check(calmFlare.every(([f, h, o, e, j]) => f === 'none' && h === 'none' && o === '0.5' && e === 'none' && j === 'none'), `${viewport.width}px: flare under reduced motion is only a static brightening`);
  await page.evaluate(() => document.querySelectorAll('.wm').forEach((w) => w.classList.remove('flaring')));
  await page.evaluate(() => document.querySelector('[data-mode]').click());
  await page.evaluate(() => document.querySelector('#pOwl').click());
  check(await page.$eval('#pOwl', (o) => !o.classList.contains('hoot')), `${viewport.width}px: owl responds without hopping in Calm mode`);
  check(await page.evaluate(() => getComputedStyle(document.querySelector('.p-owl .lid')).animationName === 'none'), `${viewport.width}px: decorative owl motion is stopped`);
  const fits = await page.evaluate(() => {
    const nodes = document.querySelectorAll('.v-today .p-btn, .p-tabs .p-tab');
    return Array.from(nodes).filter((n) => n.getClientRects().length).every((n) => {
      const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth;
    });
  });
  check(fits, `${viewport.width}px: visible actions fit the screen`);
  if (viewport.width >= 900) {
    check(await page.$eval('#pFeed', (f) => getComputedStyle(f).display === 'grid'), `${viewport.width}px: desktop content uses a card grid`);
    await page.click('.v-today .s2 [data-sheet]');
    check(await page.$eval('#pSheetWrap', (a) => a.classList.contains('on')), `${viewport.width}px: desktop devotion card opens its preview`);
    const sh = await page.evaluate(() => {
      const s = document.querySelector('.p-sheet').getBoundingClientRect(), x = document.getElementById('pSheetClose').getBoundingClientRect();
      return { w: s.width, mid: Math.abs(s.left + s.width / 2 - innerWidth / 2), title: document.getElementById('pSheetTitle').textContent, meta: document.getElementById('pSheetMeta').textContent,
        x: [x.width, x.height], label: document.getElementById('pSheetClose').getAttribute('aria-label'), focus: document.activeElement.id,
        foot: getComputedStyle(document.getElementById('pSheetFoot')).position, lock: getComputedStyle(document.querySelector('.p-view.on')).overflowY,
        measure: document.querySelector('#pSheetBody .p-txt').getBoundingClientRect().width / parseFloat(getComputedStyle(document.querySelector('#pSheetBody .p-txt')).fontSize) };
    });
    check(sh.w <= 660 && sh.w >= 560 && sh.mid < 4, `${viewport.width}px: devotion opens as a centred modal (${Math.round(sh.w)}px)`);
    check(sh.title.includes('brave') && /Devotion/.test(sh.meta), `${viewport.width}px: modal header shows the label and title`);
    check(sh.label === 'Close devotion' && sh.x[0] >= 44 && sh.x[1] >= 44 && sh.focus === 'pSheetClose', `${viewport.width}px: round close button, labelled, 44px, focused on open`);
    check(sh.foot === 'sticky' && sh.lock === 'hidden' && sh.measure < 36, `${viewport.width}px: sticky footer, background locked, readable line length`);
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    check(await page.evaluate(() => !!document.activeElement.closest('.p-sheet')), `${viewport.width}px: focus stays inside the modal`);
    await page.keyboard.press('Escape');
    check(!(await page.$eval('#pSheetWrap', (a) => a.classList.contains('on'))) && await page.evaluate(() => document.activeElement.matches('.s2 [data-sheet]')), `${viewport.width}px: Esc closes and focus returns to the card`);
    await page.click('.v-today .s2 [data-sheet]');
    await page.mouse.click(10, 300);
    check(!(await page.$eval('#pSheetWrap', (a) => a.classList.contains('on'))), `${viewport.width}px: a click on the backdrop closes it`);
    await page.click('.v-today .s2 [data-sheet]');
    await page.click('#pSheetWrap [data-read]');
    await page.waitForSelector('#pArticle.on');
    check(await page.$eval('#pArticle', (a) => a.classList.contains('on')), `${viewport.width}px: desktop devotion card opens its article`);
    await page.goto(base);
    await page.waitForSelector('#app[data-ready]');
  }
  await page.screenshot({ path: `test-results/home-${viewport.width}.png` });
  await context.close();
}

// ---------- Read page: Midnight & Gold colours ----------
for (const [theme, exp] of [['night', { bg: 'rgb(15, 21, 48)', ink: 'rgb(246, 238, 220)', gold: 'rgb(242, 196, 107)' }], ['day', { bg: 'rgb(238, 241, 248)', ink: 'rgb(27, 36, 71)', gold: 'rgb(122, 78, 0)', card: 'rgb(255, 255, 255)' }]]) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.addInitScript((t) => { localStorage.setItem('ll.theme', t); localStorage.setItem('ll.calm', '1'); }, theme);
  const pg = await ctx.newPage(); await pg.goto(base + '#read'); await pg.waitForSelector('#pCards .p-card');
  const r = await pg.evaluate(() => { const v = getComputedStyle(document.querySelector('.v-read')); const c = document.querySelector('#pCards .p-card'); const cs = getComputedStyle(c);
    return { bg: v.backgroundColor, img: v.backgroundImage, ink: cs.color, cardBg: cs.backgroundColor, cardImg: cs.backgroundImage, cardImgSize: cs.backgroundSize, kick: getComputedStyle(c.querySelector('.p-kicker')).color, sheen: getComputedStyle(c, '::before').content, bw: cs.borderTopWidth, bc: cs.borderTopColor, bf: cs.backdropFilter, anim: cs.animationName }; });
  check(r.bg === exp.bg && /radial-gradient/.test(r.img), `read ${theme}: midnight & gold page background (${r.bg})`);
  check(r.ink === exp.ink && r.kick === exp.gold, `read ${theme}: card text ${r.ink}, kicker ${r.kick}`);
  check((theme === 'night' ? r.cardBg === 'rgba(28, 38, 80, 0.42)' && /242, 196, 107/.test(r.cardImg) : r.cardBg === 'rgba(255, 255, 255, 0.5)') && /100% 1.5px/.test(r.cardImgSize), `read ${theme}: translucent glass card with 1.5px hairline (${r.cardBg})`);
  check(/blur\(20px\)/.test(r.bf) && /saturate/.test(r.bf), `read ${theme}: frosted blur + saturate (${r.bf})`);
  check(parseFloat(r.bw) >= 1 && /border: 1.5px solid rgba\(242,196,107,.7\)/.test(await (await fetch(base + 'css/app.css')).text()) && (theme === 'night' ? /242, 196, 107, 0.7/ : /184, 134, 43/).test(r.bc), `read ${theme}: visible gold border (${r.bw} ${r.bc})`);
  check(r.anim === 'none', `read ${theme}: calm, no card animation`);
  await ctx.close();
}

// ---------- Read page layout: header seamless + aligned, tight featured card, visible hairline, AA over desktop glow ----------
for (const w of [390, 1024, 1280, 1440]) for (const theme of ['night', 'day']) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w < 500 ? 844 : 900 } });
  await ctx.addInitScript((t) => { localStorage.setItem('ll.theme', t); }, theme);
  const pg = await ctx.newPage(); await pg.goto(base + '#read'); await pg.waitForSelector('#pCards .p-card'); await pg.waitForTimeout(600);
  const r = await pg.evaluate(() => { const R = (e) => e.getBoundingClientRect(); const h = document.querySelector('.v-read .p-head'); const c = document.querySelector('#pCards .p-card.feat'); const f = document.querySelector('.v-read .p-filter');
    const t = h.querySelector('h1, h2, h3') || h; const tr = document.createRange(); tr.selectNodeContents(t);
    return { title: Math.round(tr.getBoundingClientRect().left), card: Math.round(R(c).left), filt: f ? Math.round(R(f).left) : null, headBg: getComputedStyle(h).backgroundColor, gap: R(c.querySelector('.p-kicker')).top - R(c).top,
      hair: [...document.querySelectorAll('#pCards .p-card')].every((x) => { const a = getComputedStyle(x, '::after'); return parseFloat(a.height) >= 1.5 && parseFloat(a.height) <= 2 && /gradient/.test(a.backgroundImage); }) }; });
  check(Math.abs(r.title - r.card) <= 2 && (r.filt === null || Math.abs(r.filt - r.card) <= 2), `read ${w} ${theme}: title/filter aligned with cards (${r.title}/${r.filt}/${r.card})`);
  if (w >= 900) check(r.headBg === 'rgba(0, 0, 0, 0)', `read ${w} ${theme}: header is seamless (transparent)`);
  check(r.gap <= 24, `read ${w} ${theme}: featured card has no empty band (${Math.round(r.gap)}px above kicker)`);
  check(r.hair, `read ${w} ${theme}: thin gold hairline on every card`);
  await ctx.close();
}

// ---------- Reel caption: desktop book spread ----------
{
  const pixelMin = async (pg, sel) => {
    const texts = await pg.evaluate((sel) => { const els = [...document.querySelectorAll(sel)]; const t = els.map((e) => { const g = document.createRange(); g.selectNodeContents(e); return { s: e.className || e.tagName, rs: [...g.getClientRects()].map((r) => ({ x: r.left, y: r.top, w: r.width, h: r.height })), color: getComputedStyle(e).color }; });
      const st = document.createElement('style'); st.id = 'tx'; st.textContent = '.p-rsheet-in .bk-kick,.p-rsheet-in h3,.p-rsheet-in p,.p-rsheet-in p::first-letter,.p-rsheet-in .bk-acts span{color:transparent!important}'; document.head.appendChild(st); return t; }, sel);
    await pg.waitForTimeout(80); const png = (await pg.screenshot()).toString('base64'); await pg.evaluate(() => document.getElementById('tx').remove());
    return pg.evaluate(async ({ png, texts }) => { const img = new Image(); img.src = 'data:image/png;base64,' + png; await img.decode(); const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
      const lum = (c) => { const v = c.map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }; const parse = (s) => s.match(/[\d.]+/g).map(Number).slice(0, 3);
      let min = 99, w = ''; for (const t of texts) { const A = lum(parse(t.color)); for (const q of t.rs) { if (q.w < 1) continue; const d = g.getImageData(Math.floor(q.x), Math.floor(q.y), Math.max(1, Math.floor(q.w)), Math.max(1, Math.floor(q.h))).data;
        for (let i = 0; i < d.length; i += 8) { const B = lum([d[i], d[i + 1], d[i + 2]]); const c = (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05); if (c < min) { min = c; w = t.s; } } } } return { min, w }; }, { png, texts });
  };
  const TEXT = '.p-rsheet-in .bk-kick, .p-rsheet-in h3, .p-rsheet-in p, .p-rsheet-in .bk-acts span';
  for (const theme of ['night', 'day']) for (const [name, open] of [['robe', '.p-whero'], ['noah', '.p-wcard >> nth=0'], ['jonah', '.p-wcard >> nth=1']]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
    await ctx.addInitScript((t) => { localStorage.setItem('ll.theme', t); localStorage.setItem('ll.calm', '1'); }, theme);
    const pg = await ctx.newPage(); await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.waitForTimeout(500);
    await pg.click(open); await pg.waitForTimeout(700); await pg.click('.p-reel.on .more'); await pg.waitForTimeout(300);
    const st = await pg.evaluate(() => { const w = document.querySelector('.p-wplayer'), i = document.querySelector('.p-rsheet-in'), cs = getComputedStyle(i), r = document.querySelector('.p-reel.on');
      return { book: w.classList.contains('book'), style: i.dataset.style, bf: cs.backdropFilter, bg: cs.backgroundImage, anim: cs.animationName, side: getComputedStyle(r.querySelector('.side')).visibility, focus: document.activeElement.className,
        feedR: Math.round(document.querySelector('.p-wplayer .p-feed').getBoundingClientRect().right), pageL: Math.round(i.getBoundingClientRect().left), hair: getComputedStyle(i.querySelector('.bk-hair')).display, h3: getComputedStyle(i.querySelector('h3')).fontFamily + ' ' + getComputedStyle(i.querySelector('h3')).fontStyle }; });
    check(st.book && st.style === (theme === 'night' ? 'dark' : 'light'), `book ${name} ${theme}: opens as a book spread with the ${st.style} page`);
    check(/blur\(18px\)/.test(st.bf) && /saturate\(1\.8\)/.test(st.bf) && /rgba\(/.test(st.bg), `book ${name} ${theme}: translucent glass page (${st.bf})`);
    check(Math.abs(st.feedR - st.pageL) <= 2 && st.hair === 'block', `book ${name} ${theme}: page meets the reel at the spine, gold hairline shown`);
    check(st.side === 'hidden', `book ${name} ${theme}: the reel's own Save/Share are hidden (only the page has them)`);
    check(/Newsreader/.test(st.h3) && /italic/.test(st.h3), `book ${name} ${theme}: Newsreader italic title`);
    check(st.anim === 'none', `book ${name} ${theme}: calm mode opens instantly`);
    check(st.focus === 'p-rsheet-x', `book ${name} ${theme}: focus moves to Close`);
    const r = await pixelMin(pg, TEXT);
    check(r.min >= 4.5, `book ${name} ${theme}: page text vs the busiest pixel behind it ${r.min.toFixed(2)}:1 (AA 4.5, worst ${r.w})`);
    if (name === 'robe' && theme === 'night') {
      await pg.click('.bk-save'); await pg.waitForTimeout(100);
      check(await pg.$eval('.bk-save', (b) => b.getAttribute('aria-pressed')) === 'true' && await pg.$eval('.p-reel.on .save', (b) => b.classList.contains('saved')), 'book: Save on the page saves the reel');
      await pg.click('.bk-save');
      await pg.keyboard.press('Escape'); await pg.waitForTimeout(100);
      check(await pg.evaluate(() => document.getElementById('pReelSheet').hidden && !document.querySelector('.p-wplayer').classList.contains('book') && document.activeElement.classList.contains('more')), 'book: Esc closes the page and returns focus to "more"');
    }
    await ctx.close();
  }
  // reduced motion (no calm): instant; phone keeps the bottom sheet
  { const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); const pg = await ctx.newPage();
    await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.click('.p-whero'); await pg.waitForTimeout(700); await pg.click('.p-reel.on .more'); await pg.waitForTimeout(100);
    check(await pg.evaluate(() => { const i = document.querySelector('.p-rsheet-in'), f = document.querySelector('.p-wplayer .p-feed'); return getComputedStyle(i).animationName === 'none' && /^0s/.test(getComputedStyle(f).transitionDuration); }), 'book: reduced motion opens instantly (no slide)');
    await ctx.close(); }
  { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); const pg = await ctx.newPage();
    await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.click('.p-whero'); await pg.waitForTimeout(700); await pg.click('.p-reel.on .more'); await pg.waitForTimeout(200);
    check(await pg.evaluate(() => !document.querySelector('.p-wplayer').classList.contains('book') && getComputedStyle(document.querySelector('.bk-acts')).display === 'flex' && getComputedStyle(document.querySelector('.p-rsheet-in .handle')).display !== 'none'), 'book: phones keep the bottom sheet (with Love/Save/Share and a grab handle)');
    await ctx.close(); }
  // phone sheet: same reel-coloured glass at 390px, all reels, day and night
  for (const theme of ['night', 'day']) for (const [name, open] of [['robe', '.p-whero'], ['noah', '.p-wcard >> nth=0'], ['jonah', '.p-wcard >> nth=1']]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
    await ctx.addInitScript((t) => { localStorage.setItem('ll.theme', t); localStorage.setItem('ll.calm', '1'); }, theme);
    const pg = await ctx.newPage(); await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.waitForTimeout(500);
    await pg.click(open); await pg.waitForTimeout(700); await pg.click('.p-reel.on .more'); await pg.waitForTimeout(300);
    const st = await pg.evaluate(() => { const sh = document.getElementById('pReelSheet'), i = sh.querySelector('.p-rsheet-in'), cs = getComputedStyle(i), h3 = getComputedStyle(i.querySelector('h3')), p = getComputedStyle(i.querySelector('p')), r = document.querySelector('.p-wplayer .p-reel.on');
      return { style: i.dataset.style, bf: cs.backdropFilter, bg: cs.backgroundImage, scrim: getComputedStyle(sh).backgroundImage + ' ' + getComputedStyle(sh).backgroundColor + ' ' + getComputedStyle(sh).backdropFilter, anim: cs.animationName,
        h3: h3.fontFamily + ' ' + h3.fontStyle + ' ' + h3.fontSize, p: p.fontFamily + ' ' + p.fontSize, hair: getComputedStyle(i.querySelector('.bk-hair')).display, kick: getComputedStyle(i.querySelector('.bk-kick')).textTransform,
        acts: i.querySelectorAll('.bk-acts button').length, side: getComputedStyle(r.querySelector('.side')).visibility, focus: document.activeElement.className, xw: i.querySelector('.p-rsheet-x').getBoundingClientRect().width }; });
    check(st.style === (theme === 'night' ? 'dark' : 'light') && /blur\(18px\)/.test(st.bf) && /saturate\(1\.8\)/.test(st.bf) && /rgba\(/.test(st.bg), `sheet ${name} ${theme}: ${st.style} reel-coloured glass (${st.bf})`);
    check(/none rgba\(0, 0, 0, 0\) none/.test(st.scrim), `sheet ${name} ${theme}: no scrim behind the sheet, the reel blurs through (${st.scrim})`);
    check(/Newsreader/.test(st.h3) && /italic/.test(st.h3) && /^(28|29|30)/.test(st.h3.split(' ').pop()) && /Newsreader/.test(st.p) && /18\.5px/.test(st.p), `sheet ${name} ${theme}: Newsreader italic title and 18.5px Newsreader caption (${st.h3.split(' ').slice(-2).join(' ')})`);
    check(st.hair === 'block' && st.kick === 'uppercase' && st.acts === 3 && st.side === 'hidden' && st.xw >= 44, `sheet ${name} ${theme}: hairline, label, Love/Save/Share in the sheet only, 44px close`);
    check(st.anim === 'none' && st.focus === 'p-rsheet-x', `sheet ${name} ${theme}: calm opens instantly, focus on Close`);
    const r = await pixelMin(pg, TEXT);
    check(r.min >= 4.5, `sheet ${name} ${theme}: text vs the busiest pixel behind it ${r.min.toFixed(2)}:1 (AA 4.5, worst ${r.w})`);
    if (name === 'jonah' && theme === 'night') { await pg.keyboard.press('Escape'); await pg.waitForTimeout(100);
      check(await pg.evaluate(() => document.getElementById('pReelSheet').hidden && document.activeElement.classList.contains('more')), 'sheet: Esc closes and returns focus to "more"'); }
    await ctx.close();
  }
  { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); const pg = await ctx.newPage();
    await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.click('.p-whero'); await pg.waitForTimeout(700); await pg.click('.p-reel.on .more'); await pg.waitForTimeout(100);
    check(await pg.$eval('.p-rsheet-in', (i) => getComputedStyle(i).animationName === 'none'), 'sheet: reduced motion shows it instantly');
    await ctx.close(); }
  // LED running light on the hairline: runs only while the reel plays; static in calm / reduced motion
  for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const tag = vp.width > 900 ? 'desktop' : 'phone';
    const ctx = await browser.newContext({ viewport: vp }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); const pg = await ctx.newPage();
    await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.click('.p-whero'); await pg.waitForTimeout(800);
    const led = () => pg.evaluate(() => { const l = document.querySelector('.p-rsheet-in .bk-led'), a = l.getAnimations()[0];
      return { x: new DOMMatrix(getComputedStyle(l).transform).m41, state: a ? a.playState : 'none', props: a ? [...new Set(a.effect.getKeyframes().flatMap((k) => Object.keys(k)).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)))] : [] }; });
    await pg.click('.p-reel.on .more'); await pg.waitForTimeout(150);
    const a1 = await led(); await pg.waitForTimeout(700); const a2 = await led();
    check(a1.state === 'running' && Math.abs(a2.x - a1.x) > 5, `led ${tag}: the light travels while the reel plays (${a1.x.toFixed(0)} → ${a2.x.toFixed(0)}px)`);
    check(a1.props.join() === 'transform', `led ${tag}: animates transform only (${a1.props.join()})`);
    // the mute/sound control never covers Close: native controls are removed while the caption is open
    const ov = await pg.evaluate(() => { const x = document.querySelector('.p-rsheet-x').getBoundingClientRect(); const top = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
      return { hit: !!(top && top.closest('.p-rsheet-x')), vids: [...document.querySelectorAll('.p-wplayer .p-reel video')].every((v) => !v.hasAttribute('controls')) }; });
    check(ov.hit && ov.vids, `led ${tag}: nothing (sound control or video controls) sits on top of Close`);
    await pg.keyboard.press('Escape'); await pg.waitForTimeout(100);
    await pg.keyboard.press(' '); await pg.waitForTimeout(150); // pause the reel
    await pg.click('.p-reel.on .more'); await pg.waitForTimeout(150);
    const p1 = await led(); await pg.waitForTimeout(600); const p2 = await led();
    check(p1.state === 'paused' && Math.abs(p2.x - p1.x) < 0.5, `led ${tag}: the light stops in place while the reel is paused`);
    await ctx.close();
  }
  { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); const pg = await ctx.newPage();
    await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.click('.p-whero'); await pg.waitForTimeout(800);
    // Merged with #26: reel videos never carry native controls (the app's own sound toggle replaces the
    // mute pill), so nothing can sit on top of the caption sheet, open or closed.
    await pg.click('.p-reel.on .more'); await pg.waitForTimeout(150);
    check(await pg.evaluate(() => [...document.querySelectorAll('.p-wplayer .p-reel video')].every((v) => !v.hasAttribute('controls'))), 'led: no native video controls (mute pill) while the caption sheet is open');
    await pg.keyboard.press('Escape'); await pg.waitForTimeout(100);
    check(await pg.evaluate(() => [...document.querySelectorAll('.p-wplayer .p-reel video')].every((v) => !v.hasAttribute('controls')) && !!document.querySelector('.p-reel.on .p-rsound')), 'led: after closing, still no native controls; the sound toggle is the control');
    await ctx.close(); }
  for (const [label, opts, init] of [['calm', {}, true], ['reduced motion', { reducedMotion: 'reduce' }, false]]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); if (init) await ctx.addInitScript(() => localStorage.setItem('ll.calm', '1'));
    const pg = await ctx.newPage(); await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero'); await pg.click('.p-whero'); await pg.waitForTimeout(800);
    await pg.click('.p-reel.on .more'); await pg.waitForTimeout(150);
    const s = await pg.evaluate(() => { const l = document.querySelector('.p-rsheet-in .bk-led'); return { n: l.getAnimations().length, x: new DOMMatrix(getComputedStyle(l).transform).m41, w: l.getBoundingClientRect().width, glow: getComputedStyle(l).boxShadow }; });
    check(s.n === 0 && s.x > s.w && /rgb/.test(s.glow), `led: ${label} shows a static centred glow, no movement`);
    await ctx.close();
  }
  // any picked colour: text, accent and button text pass AA on the page colour
  { const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' })); const pg = await ctx.newPage(); await pg.goto(base + '#watch'); await pg.waitForSelector('.p-whero');
    const worst = await pg.evaluate(() => { const lum = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, k) => a + v * [0.2126, 0.7152, 0.0722][k], 0);
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      let w = 99, at = ''; for (let n = 0; n < 400; n++) { const c = '#' + [0, 0, 0].map(() => ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2)).join('');
        for (const st of ['dark', 'light', 'clear']) { const v = window.LL_pagePalette(c, st); const m = Math.min(ratio(v.text, v.p1), ratio(v.text, v.p2), ratio(v.acc, v.p1), ratio(v.acc, v.p2), ratio(v.onacc, v.acc)); if (m < w) { w = m; at = c + ' ' + st; } } } return { w, at }; });
    check(worst.w >= 4.5, `book: 400 random page colours x 3 styles keep text/accent/button AA on the page colour (worst ${worst.w.toFixed(2)} at ${worst.at})`);
    await ctx.close(); }
}

// Phone wordmark: "Salt and Light" sits above the Today circles on phones (compact), and only in the top bar on desktop.
{
  const sizes = [{ width: 412, height: 915, fs: 21, dayFs: 22 }, { width: 340, height: 700, fs: 18, dayFs: 18 }];
  for (const v of sizes) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, isMobile: true, hasTouch: true, serviceWorkers: 'block' }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
    const page = await ctx.newPage(); await page.goto(base); await page.waitForSelector('#app[data-ready]');
    for (const night of [false, true]) {
      if ((await page.$eval('#app', (a) => a.classList.contains('night'))) !== night) { await page.click('.p-rings [data-mode]'); await page.waitForTimeout(300); }
      const r = await page.evaluate(() => {
        const wm = document.querySelector('.p-rings .p-rwm .wm'), ring = document.querySelector('.p-rings .p-mode');
        const b = wm.getBoundingClientRect(), rb = ring.getBoundingClientRect(), cs = getComputedStyle(wm);
        const k = document.querySelector('.v-today .p-slide.s1 .p-kicker');
        return { visible: b.width > 60 && b.height > 0, fs: parseFloat(cs.fontSize), above: b.bottom <= rb.top, inView: b.left >= 0 && b.right <= innerWidth,
          brand: getComputedStyle(document.querySelector('.p-brand')).display, kickerBelow: !k || k.getBoundingClientRect().top >= rb.bottom, bg: cs.backgroundColor, color: getComputedStyle(wm.querySelector('.wm-s')).color,
          beam: getComputedStyle(wm, '::before').backgroundImage, hair: getComputedStyle(wm, '::after').backgroundImage, anim: getComputedStyle(wm, '::before').animationName, beamOn: getComputedStyle(wm, '::before').display !== 'none',
          shadow: getComputedStyle(wm.querySelector('.wm-s')).textShadow, lfilter: getComputedStyle(wm.querySelector('.wm-l')).filter, lshadow: getComputedStyle(wm.querySelector('.wm-l')).textShadow, stroke: getComputedStyle(wm.querySelector('.wm-s')).webkitTextStrokeWidth };
      });
      const mode = night ? 'night' : 'day';
      check(r.visible && r.above && r.inView, `phone ${v.width}px ${mode}: wordmark shows above the circles, inside the screen`);
      check(Math.abs(r.fs - (night ? v.fs : v.dayFs)) < 0.5, `phone ${v.width}px ${mode}: wordmark is compact (${r.fs}px)`);
      check(r.brand === 'none' && r.kickerBelow, `phone ${v.width}px ${mode}: no desktop top bar, and Today's text starts below the circles`);
      if (night) check(r.bg === 'rgba(0, 0, 0, 0)' && r.beamOn && r.beam.includes('linear-gradient') && r.hair.includes('linear-gradient'), `phone ${v.width}px night: no solid block, a soft golden beam with a fading hairline`);
      else check(r.bg === 'rgba(0, 0, 0, 0)' && !r.beamOn, `phone ${v.width}px day: no background behind the title`);
      if (!night) check(r.shadow === 'rgba(110, 50, 25, 0.4) 0px 1px 0px' && r.lshadow === r.shadow && r.lfilter === 'none' && r.stroke === '0.2px', `phone ${v.width}px day: one crisp 1px warm shadow (no highlight), hair-thin cream stroke, no filter, no dark outline (${r.shadow})`);
      check(r.color === (night ? 'rgb(246, 238, 220)' : 'rgb(255, 249, 236)'), `phone ${v.width}px ${mode}: ${night ? 'cream' : 'warm cream'} text (${r.color})`);
      check(r.anim === 'none', `phone ${v.width}px ${mode}: the beam is static`);
    }
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }); await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  const page = await ctx.newPage(); await page.goto(base); await page.waitForSelector('#app[data-ready]');
  const d = await page.evaluate(() => ({ phoneRow: getComputedStyle(document.querySelector('.p-rwm')).display, brand: document.querySelector('.p-brand .wm').getBoundingClientRect().width }));
  check(d.phoneRow === 'none' && d.brand > 60, 'desktop: the wordmark stays in the top bar and the phone row is hidden');
  await ctx.close();
}

// ---------- home live announcement + desktop Play badge grid ----------
{
  const lum = (c) => { const v = c.map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const parseRgb = (s) => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);

  async function livePage(viewport, { theme = 'day', calm = false, reduced = false, config = 'window.LL_CONFIG = {};' } = {}) {
    const context = await browser.newContext({
      viewport, serviceWorkers: 'block',
      ...(reduced ? { reducedMotion: 'reduce' } : {}),
      colorScheme: theme === 'night' ? 'dark' : 'light',
    });
    await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: config }));
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await context.route(/play\.google\.com/, (r) => r.abort());
    await context.route(/supabase\.co|example\.test/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await context.addInitScript(({ theme, calm }) => {
      localStorage.setItem('ll.theme', theme);
      if (calm) localStorage.setItem('ll.calm', '1');
    }, { theme, calm });
    const page = await context.newPage();
    await page.goto(base);
    await page.waitForSelector('#app[data-ready]');
    if (theme === 'night' && !(await page.$eval('#app', (a) => a.classList.contains('night')))) {
      await page.click('[data-mode]');
      await page.waitForFunction(() => document.getElementById('app').classList.contains('night'));
    }
    return { context, page };
  }

  // Phone shows the in-slide announcement; desktop shows the welcome one. Exactly one is visible.
  for (const [tag, vp] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }]]) {
    const { context, page } = await livePage(vp);
    const vis = await page.evaluate(() => {
      const shown = (e) => !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none');
      const all = [...document.querySelectorAll('a.p-live')];
      const visible = all.filter(shown);
      return { total: all.length, n: visible.length, inWelcome: visible.some((a) => a.closest('.p-welcome')), inSlide: visible.some((a) => a.closest('.p-slide')) };
    });
    check(vis.total === 2 && vis.n === 1 && (tag === 'desktop' ? vis.inWelcome && !vis.inSlide : vis.inSlide && !vis.inWelcome), `${tag}: exactly one live announcement is visible (${tag === 'desktop' ? 'welcome' : 'first Today slide'})`);
    await context.close();
  }

  // Contrast of the live pill text, day and night, phone and desktop (AA 4.5:1).
  for (const [tag, vp, theme] of [['phone day', { width: 390, height: 844 }, 'day'], ['phone night', { width: 390, height: 844 }, 'night'], ['desktop day', { width: 1280, height: 800 }, 'day'], ['desktop night', { width: 1280, height: 800 }, 'night']]) {
    const { context, page } = await livePage(vp, { theme });
    const r = await page.evaluate(() => {
      const shown = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
      const a = [...document.querySelectorAll('a.p-live')].find(shown);
      const cs = getComputedStyle(a);
      const k = getComputedStyle(a.querySelector('.p-live-k'));
      const m = getComputedStyle(a.querySelector('.p-live-msg'));
      const tint = (cs.getPropertyValue('--glass-tint') || '255,250,242').split(',').map((n) => +n.trim());
      const alpha = parseFloat(cs.getPropertyValue('--glass-a') || '0.9');
      // Worst likely backdrop: bright gold (day first slide) or near-black (night).
      const back = document.documentElement.classList.contains('night') || document.getElementById('app').classList.contains('night') ? [7, 11, 34] : [224, 168, 32];
      const bg = tint.map((c, i) => c * alpha + back[i] * (1 - alpha));
      return { k: k.color, m: m.color, bg, fs: parseFloat(m.fontSize) };
    });
    const bg = r.bg;
    const kR = ratio(parseRgb(r.k), bg);
    const mR = ratio(parseRgb(r.m), bg);
    check(kR >= 4.5 && mR >= 4.5, `${tag}: live announcement text is AA (${mR.toFixed(2)}:1 body, ${kR.toFixed(2)}:1 LIVE)`);
    await context.close();
  }

  // No dangling dash; LIVE stays with the start of the sentence.
  {
    const { context, page } = await livePage({ width: 360, height: 800 });
    const typo = await page.evaluate(() => {
      const a = document.querySelector('.p-slide.s1 > .p-live');
      const k = a.querySelector('.p-live-k');
      const m = a.querySelector('.p-live-msg');
      const K = k.getBoundingClientRect();
      const M = m.getBoundingClientRect();
      const liveAlone = Math.abs(K.top - M.top) > 8 && K.bottom <= M.top + 1;
      return { text: (a.textContent || '').replace(/\s+/g, ' ').trim(), hasDash: /[—–]/.test(a.textContent || ''), liveAlone };
    });
    check(!typo.hasDash && typo.text === 'LIVE Little Light: Bible Stories is now on Google Play', 'live: announcement has no em dash and keeps the approved wording');
    check(!typo.liveAlone, 'live: LIVE is not left on a line by itself');
    await context.close();
  }

  // Phone: the pill sits on its own row below Night/Calm and does not cover the labels.
  // Day clouds stay clear of the pill on phone and desktop (they drift, so compare vertical bands too).
  const liveLayout = () => {
    const box = (e) => e && e.getClientRects().length ? (() => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })() : null;
    const wide = innerWidth >= 900;
    const live = document.querySelector(wide ? '.p-welcome .p-live' : '.p-slide.s1 > .p-live');
    const L = box(live);
    const modes = [...document.querySelectorAll('.p-rings .p-mode')].map((e) => {
      const r = e.getBoundingClientRect();
      const lab = e.querySelector('.p-mlabel');
      const l = lab && lab.getClientRects().length ? lab.getBoundingClientRect() : r;
      return { name: e.getAttribute('aria-label') || '', left: Math.min(r.left, l.left), right: Math.max(r.right, l.right), top: Math.min(r.top, l.top), bottom: Math.max(r.bottom, l.bottom) };
    });
    const modeHits = modes.filter((m) => L && L.left < m.right && L.right > m.left && L.top < m.bottom && L.bottom > m.top).map((m) => m.name);
    const cloudHits = [];
    const cloudBand = [];
    document.querySelectorAll('.p-cloud').forEach((e, i) => {
      let op = 1;
      for (let x = e; x && x !== document.body; x = x.parentElement) op *= +getComputedStyle(x).opacity;
      const vis = e.getClientRects().length && op > 0.05 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
      if (!vis) return;
      const b = box(e);
      if (L && L.left < b.right && L.right > b.left && L.top < b.bottom && L.bottom > b.top) cloudHits.push(i);
      // Desktop clouds drift the full width, so a shared vertical band would sit behind the pill.
      if (wide && L && b.top < L.bottom && b.bottom > L.top) cloudBand.push(i);
    });
    const pocket = box(document.querySelector(wide ? '.p-sky .p-clouds' : '.v-today .s1 .p-clouds'));
    const pocketHit = !!(L && pocket && L.left < pocket.right && L.right > pocket.left && L.top < pocket.bottom && L.bottom > pocket.top);
    const hello = box(document.querySelector(wide ? '.p-welcome p' : '.p-hello .p-kicker, .p-hello'));
    const hitHello = !!(L && hello && L.left < hello.right && L.right > hello.left && L.top < hello.bottom && L.bottom > hello.top);
    return { modeHits, cloudHits, cloudBand, pocketHit, hitHello, live: L };
  };

  for (const [tag, vp, theme] of [['360 day', { width: 360, height: 800 }, 'day'], ['390 day', { width: 390, height: 844 }, 'day'], ['390 night', { width: 390, height: 844 }, 'night'], ['430 day', { width: 430, height: 932 }, 'day'], ['desktop day', { width: 1280, height: 800 }, 'day'], ['desktop night', { width: 1280, height: 800 }, 'night']]) {
    const { context, page } = await livePage(vp, { theme });
    const info = await page.evaluate(liveLayout);
    if (!tag.startsWith('desktop')) {
      check(info.live && info.modeHits.length === 0, `live ${tag}: pill does not overlap the Night/Calm buttons ${info.modeHits.join(',')}`);
      check(!info.hitHello, `live ${tag}: pill does not overlap the welcome text`);
      check(info.cloudHits.length === 0 && !info.pocketHit, `live ${tag}: no cloud sits behind the pill`);
    } else {
      check(info.cloudHits.length === 0 && info.cloudBand.length === 0, `live ${tag}: no cloud sits behind the pill ${info.cloudBand}`);
    }
    await context.close();
  }

  // Calm mode and prefers-reduced-motion keep the live dot still.
  {
    const { context, page } = await livePage({ width: 390, height: 844 }, { calm: true });
    const anim = await page.$eval('.p-slide.s1 > .p-live .p-live-dot', (d) => getComputedStyle(d).animationName);
    check(anim === 'none', 'live: calm mode keeps the live dot still');
    await context.close();
  }
  {
    const { context, page } = await livePage({ width: 390, height: 844 }, { reduced: true });
    const anim = await page.$eval('.p-slide.s1 > .p-live .p-live-dot', (d) => getComputedStyle(d).animationName);
    check(anim === 'none', 'live: prefers-reduced-motion keeps the live dot still');
    await context.close();
  }

  // Tapping the announcement reuses the anonymous google-play counter. /api/stat is stubbed;
  // the test never hits the live endpoint or the real Play listing.
  {
    const { context, page } = await livePage({ width: 390, height: 844 }, {
      config: 'window.LL_CONFIG = { supabaseUrl: "https://example.test", supabaseAnonKey: "test-key" };',
    });
    const posts = [];
    await page.route('**/api/stat', async (route) => {
      posts.push(route.request().postData() || '');
      await route.fulfill({ status: 204, body: '' });
    });
    const popupPromise = page.waitForEvent('popup', { timeout: 2000 }).catch(() => null);
    await page.locator('.p-slide.s1 > .p-live').click({ noWaitAfter: true });
    const popup = await popupPromise;
    if (popup) await popup.close();
    await page.waitForTimeout(250);
    check(posts.some((b) => /"post_id":"action:google-play"/.test(b) && /"event":"click"/.test(b)), 'live: a tap counts an anonymous action:google-play click through /api/stat');
    await context.close();
  }
}

await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
