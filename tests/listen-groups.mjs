// Listen groups: Prayers, Bedtime stories, Devotions. Checks how items are classified (js/seo.js listenGroup),
// that every built-in and seeded story stays a bedtime story, and that the app shows the groups in order,
// hides an empty group (so Devotions appears by itself once it has items), and keeps stories, 24 Nights and
// scheduled-post hiding. Supabase answers are mocked; /api/stat is never called.
// Run: npm test
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import '../tests/support/no-live-db.mjs';
import { chromium } from 'playwright';
import { SEO } from '../lib/head.mjs';
import { serve } from '../scripts/serve.mjs';

let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }
const root = new URL('..', import.meta.url);

// ---- classification ----
const g = (o) => SEO.listenGroup(o);
check(SEO.LISTEN_GROUPS.map((x) => x.key).join() === 'prayer,story,devotion' && SEO.LISTEN_GROUPS.map((x) => x.title).join() === 'Prayers,Bedtime stories,Devotions', 'groups: Prayers, Bedtime stories, Devotions, in that order');
check(g({ title: 'Stay close tonight', meta: 'Prayer' }) === 'prayer' && g({ title: 'x', meta: 'Prayer for families' }) === 'prayer', 'audio Kind Prayer is a prayer');
check(g({ title: 'God sees the heart', meta: 'Devotion' }) === 'devotion', 'audio Kind Devotion is a devotion');
check(g({ title: 'David and Jonathan', meta: 'Bible story for kids' }) === 'story', 'audio Kind Bible story for kids is a bedtime story');
check(g({ title: 'Evening prayer', meta: 'Audio' }) === 'prayer' && g({ title: 'Morning thanks', meta: 'Audio' }) === 'devotion', 'audio with no Kind: a prayer by its title, otherwise a devotion');
check(g({ title: 'x', meta: 'Devotion', category: 'prayer' }) === 'prayer', 'an explicit category wins over Kind');
const nights = { slug: 'a-prayer-heard-bedtime-story', title: 'A Prayer Heard', series: '24 Nights to Bethlehem', episode: 6, story: ['x'] };
check(g(nights) === 'story', 'a bedtime story called "A Prayer Heard" stays a story (titles and slugs are not used for stories)');
check(g({ slug: 's', title: 'T', series: 'Sunday Family Prayer', story: ['x'] }) === 'prayer', 'a story in a "Sunday Family Prayer" series is a prayer');
check(g({ slug: 's', title: 'T', series: 'Bedtime Bible Stories for Kids', story: ['x'], category: 'devotion' }) === 'devotion', 'a story with category devotion is a devotion');
check(g({ slug: 's', title: 'T', series: 'Goodnight Little Light', story: ['x'] }) === 'story' && g({ slug: 's', title: 'T', story: ['x'] }) === 'story', 'Goodnight Little Light stories and stories with no series are bedtime stories');
const label = (o) => SEO.storyRowLabel(o);
const rowPrayer = SEO.storyRowsHtml([{ slug: 'p', title: 'P', story: ['x'], category: 'prayer', dur: 61, episode: 1 }, { slug: 'q', title: 'Q', story: ['x'], series: 'Sunday Family Prayer', category: 'prayer', dur: 61, episode: 1 }]);
check(rowPrayer.includes('<small>Prayer \u00b7 1:01</small>') && rowPrayer.includes('<small>Sunday Family Prayer #1 \u00b7 1:01</small>'), 'story rows: a row with no series drops the number; a row with a series shows "Series #N"');
// Real series names, as they are in the posts today: two series are mixed, so every number carries its series name.
check(label({ slug: 'a', story: ['x'], series: 'Bedtime Bible Stories for Kids', episode: 2 }) === 'Bedtime Bible Stories for Kids #2' && label({ slug: 'b', story: ['x'], series: 'Goodnight Little Light', episode: 1 }) === 'Goodnight Little Light #1' && label(nights) === '24 Nights to Bethlehem #6', 'story labels use each post\'s own series name (Bedtime Bible Stories for Kids #2, Goodnight Little Light #1, 24 Nights to Bethlehem #6)');
check(label({ slug: 'c', story: ['x'], series: '  ', episode: 3 }) === 'Bedtime Bible story' && label({ slug: 'd', story: ['x'], episode: 3 }) === 'Bedtime Bible story' && label({ slug: 'e', story: ['x'], series: 'Goodnight Little Light' }) === 'Goodnight Little Light', 'story labels: no series name means no number; a series with no number shows just the series')

// ---- every built-in story, and every committed seed, is a bedtime story ----
const ctx = { console, URL, Date, JSON, Math, Promise, document: { currentScript: null }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(await readFile(new URL('js/content.js', root), 'utf8'), ctx);
const C = JSON.parse(JSON.stringify(ctx.LL_CONTENT));
check(C.bedtimeStories.length > 0 && C.bedtimeStories.every((x) => g(x) === 'story'), `built-in stories are all bedtime stories (${C.bedtimeStories.length})`);
const seeds = (await Promise.all(['20261121_24_nights_01_03', '20261122_24_nights_04_06', '20261121_four_friends_story', '20261027_elijah_story', '20261027_smallest_star_story', '20261031_storm_story'].map((n) => readFile(new URL(`supabase/seed/${n}.sql`, root), 'utf8'))));
check(seeds.every((sql) => !/"category"\s*:/.test(sql)), 'committed story seeds carry no category, so they classify as bedtime stories');

// ---- Studio: a story can be put under Prayers or Devotions; the value is kept in fields.category (no database change) ----
const studioJs = await readFile(new URL('studio/studio.js', root), 'utf8');
check(/Group on Listen/.test(studioJs) && /'printables', 'category'\]/.test(studioJs) && /category: 'Listen group'/.test(studioJs), 'Studio: story form has a "Group on Listen" choice saved as fields.category');
check(!/alter table|create table/i.test(await readFile(new URL('js/seo.js', root), 'utf8')), 'no database change is needed: groups come from existing fields (audio Kind, story series) or the optional jsonb category');

// ---- app (mocked Supabase) ----
execFileSync(process.execPath, [new URL('../scripts/build-pages.mjs', import.meta.url).pathname], { stdio: 'ignore', env: { ...process.env, PRERENDER_STUDIO: '0' } });
const server = await serve(0, { root: 'dist', headers: true });
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
const past = new Date(Date.now() - 86400e3).toISOString(), future = new Date(Date.now() + 5 * 86400e3).toISOString();  // Supabase's own rules only return posts that are due; the app also checks stories itself
const story = (slug, publish_at, extra = {}) => ({ id: slug, type: 'story', status: 'scheduled', publish_at, title: 'Test ' + slug, slug, show_on_today: false, media_url: 'https://svlvlmyugyadmehjwudm.supabase.co/storage/v1/object/public/media/stories/t.mp3',
  fields: { series: 'Bedtime Bible Stories for Kids', episode: 3, narrator: 'Mr. Ginting', desc: 'A test story.', seconds: 200.5, story: 'Para one.', prayer: 'Dear God. Amen.', goodnight: 'Night.', verse: 'Peace.', ref: 'Psalm 4:8', questions: 'Q1?\nQ2?\nQ3?', ...extra } });
const audio = (id, title, kind, extra = {}) => ({ id, type: 'audio', status: 'published', publish_at: past, title, slug: 'audio-' + id, show_on_today: false, media_url: 'https://svlvlmyugyadmehjwudm.supabase.co/storage/v1/object/public/media/audio/t.mp3', fields: { kind, minutes: '1:30', ...extra } });

async function open(posts, vp = { width: 390, height: 844 }, opts = {}) {
  const context = await browser.newContext({ viewport: vp, serviceWorkers: 'block', reducedMotion: opts.reduced ? 'reduce' : 'no-preference' });
  await context.route('**/api/stat', (r) => r.fulfill({ status: 204, body: '' }));
  await context.route('**/rest/v1/posts?**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(posts) }));
  await context.route('**/rest/v1/site_settings?**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await context.addInitScript((t) => { localStorage.setItem('ll.theme', t); }, opts.theme || 'day');
  const page = await context.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/listen');
  await page.waitForSelector('#app[data-ready]');
  await page.waitForSelector('#pGn .p-gnrow');
  await page.waitForTimeout(250);
  return { context, page, errors };
}
const state = (page) => page.evaluate(() => {
  const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  const groups = ['#pLgPrayer', '#pGnWrap', '#pLgDevotion'].map((s) => document.querySelector(s));
  return { shown: groups.filter(vis).map((e) => e.dataset.lg), titles: groups.filter(vis).map((e) => e.querySelector('.p-sec').textContent),
    nav: vis(document.querySelector('#pLgNav')) ? [...document.querySelectorAll('#pLgNav button')].map((b) => b.textContent) : null,
    tops: groups.filter(vis).map((e) => Math.round(e.getBoundingClientRect().top)),
    rows: Object.fromEntries(['#pLgPrayerL', '#pGn', '#pLgDevotionL'].map((s) => [s, [...document.querySelectorAll(s + ' .p-row')].map((r) => r.textContent.replace(/\s+/g, ' ').trim())])) };
});

try {
  // A: today's content shape: only stories, one recording. One group, no chips, no empty headings.
  {
    const { context, page, errors } = await open([story('test-live-story', past), story('test-future-story', future)]);
    const s = await state(page);
    check(s.shown.join() === 'story' && s.titles[0] === 'Bedtime stories' && s.nav === null, 'only stories today: just Bedtime stories shows, with no empty Prayers or Devotions and no jump chips');
    check(!s.rows['#pGn'].join('|').includes('test-future-story') && s.rows['#pGn'].some((t) => t.includes('Test test-live-story')) && s.rows['#pGn'].some((t) => t.includes('Jonah and the Whale')), 'stories: the live Studio story and Jonah are listed, the scheduled one stays hidden');
    check(errors.length === 0, 'groups: no script errors ' + errors.join(' | '));
    await context.close();
  }
  // C: live-shaped data (the real titles and series as they are today): exact row labels, and the featured card.
  const liveShaped = [['elijah-still-small-voice-bedtime-story', 'Elijah and the Still Small Voice', 'Bedtime Bible Stories for Kids', 2], ['the-smallest-star', 'The Smallest Star', 'Goodnight Little Light', 1], ['pip-and-the-heavy-acorn', 'Pip and the Heavy Acorn', 'Goodnight Little Light', 2],
    ['jesus-calms-the-storm', 'Jesus Calms the Storm', 'Bedtime Bible Stories for Kids', 3], ['four-friends-on-the-roof-bedtime-story', 'Four Friends on the Roof', 'Bedtime Bible Stories for Kids', 4], ['a-promise-of-a-baby-bedtime-story', 'A Promise of a Baby', '24 Nights to Bethlehem', 1]]
    .map(([slug, title, series, episode]) => ({ ...story(slug, past, { series, episode }), title }));
  for (const theme of ['day', 'night']) for (const vp of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const { context, page, errors } = await open(liveShaped, vp, { theme });
    const tag = `${vp.width} ${theme}`;
    const s = await state(page);
    const labels = await page.$$eval('#pGn .p-gnrow', (rs) => rs.map((r) => [r.querySelector('b').textContent, r.querySelector('small').textContent.split(' \u00b7 ')[0]].join(' | ')));
    const want = ['Jonah and the Whale | Bedtime Bible Stories for Kids #1', 'Elijah and the Still Small Voice | Bedtime Bible Stories for Kids #2', 'The Smallest Star | Goodnight Little Light #1', 'Pip and the Heavy Acorn | Goodnight Little Light #2', 'Jesus Calms the Storm | Bedtime Bible Stories for Kids #3', 'Four Friends on the Roof | Bedtime Bible Stories for Kids #4', 'A Promise of a Baby | 24 Nights to Bethlehem #1'];
    check(want.length === labels.length && want.every((w) => labels.includes(w)), `${tag}: every story row carries its own series name and number (${labels.join(' ; ')})`);
    const g2 = await page.evaluate(async () => {
      const v = document.querySelector('.v-listen'), head = v.querySelector('.p-head'), card = v.querySelector('.p-now'), r = (e) => e.getBoundingClientRect();
      const before = { head: r(head).top, card: r(card).top, h: r(card).height };
      const out = { pos: getComputedStyle(head).position, vw: v.clientWidth, left: r(card).left, right: r(card).right, headBottom: r(head).bottom, cardTop: r(card).top, vis: card.querySelector('.p-btn').getBoundingClientRect().right <= r(card).right && r(card.querySelector('b')).right <= r(card).right, scrollW: card.scrollWidth - card.clientWidth };
      v.scrollTop = 60; await new Promise((x) => setTimeout(x, 100));
      out.afterHeadBottom = r(head).bottom; out.afterCardTop = r(card).top; out.overlapScrolled = r(head).bottom > r(card).top && r(head).top < r(card).bottom;
      return { ...out, before };
    });
    const col = vp.width >= 900 ? 920 : vp.width;
    check(g2.pos === 'static' && !g2.overlapScrolled && g2.headBottom <= g2.cardTop + 0.5, `${tag}: the Listen title bar does not stay on top of the featured card (position ${g2.pos}, never overlaps when scrolled)`);
    check(g2.left >= 0 && g2.right <= g2.vw && Math.abs(g2.left - (g2.vw - g2.right) - (vp.width >= 900 ? 0 : 0)) <= (vp.width >= 900 ? 2 : 1) && g2.scrollW <= 1 && g2.vis, `${tag}: the featured card fits inside the screen with equal side margins and its title and Play button are inside it (left ${Math.round(g2.left)}, right ${Math.round(g2.right)} of ${g2.vw})`);
    check(errors.length === 0, `${tag}: live-shaped data: no script errors ` + errors.join(' | '));
    await context.close();
  }
  // B: a prayer and two devotions, a story-type prayer and 24 Nights: all three groups, in order, with jump chips.
  const posts = [
    story('night-1', past, { series: '24 Nights to Bethlehem', episode: 1 }),
    story('sunday-prayer-1', past, { series: 'Sunday Family Prayer', episode: 1 }),
    audio('p1', 'Bedtime prayer: stay close tonight', 'Prayer'),
    audio('d1', 'God sees the heart', 'Devotion'),
    audio('d2', 'Keep building', 'Devotion'),
  ];
  for (const theme of ['day', 'night']) for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const { context, page, errors } = await open(posts, vp, { theme });
    const s = await state(page);
    const tag = `${vp.width} ${theme}`;
    check(s.shown.join() === 'prayer,story,devotion' && s.titles.join() === 'Prayers,Bedtime stories,Devotions' && s.tops[0] < s.tops[1] && s.tops[1] < s.tops[2], `${tag}: Prayers, Bedtime stories, Devotions show in that order`);
    check(s.nav && s.nav.join() === 'Prayers,Bedtime stories,Devotions', `${tag}: jump chips list the three groups`);
    check(s.rows['#pLgPrayerL'].length === 2 && s.rows['#pLgPrayerL'].some((t) => t.includes('Bedtime prayer')) && s.rows['#pLgPrayerL'].some((t) => t.includes('Test sunday-prayer-1')), `${tag}: Prayers holds the prayer audio and the story-type prayer`);
    check(s.rows['#pLgDevotionL'].length === 3 && s.rows['#pLgDevotionL'].some((t) => t.includes('God sees the heart')) && s.rows['#pLgDevotionL'].some((t) => t.includes('Keep building')) && s.rows['#pLgDevotionL'].some((t) => t.includes('Psalm 56:3')), `${tag}: Devotions holds the two new devotions and the Psalm 56:3 recording`);
    check(s.rows['#pGn'].some((t) => t.includes('Test night-1')) && !s.rows['#pGn'].some((t) => t.includes('Test sunday-prayer-1')) && !s.rows['#pGn'].join('|').includes('Bedtime prayer'), `${tag}: Bedtime stories keeps the 24 Nights story and not the prayers`);
    const aa = await page.evaluate(() => {
      const c = getComputedStyle(document.querySelector('.p-lgchip')), h = getComputedStyle(document.querySelector('#pGnWrap .p-sec'));
      return { chip: c.color, head: h.color, minH: document.querySelector('.p-lgchip').getBoundingClientRect().height, hscroll: ['#pLgNav', '#pLgPrayer', '#pGnWrap', '#pLgDevotion'].some((q) => document.querySelector(q).getBoundingClientRect().right > innerWidth + 1) || document.scrollingElement.scrollWidth > innerWidth + 1 };
    });
    const lum = (rgb) => { const [r, g2, b] = rgb.match(/\d+/g).map(Number).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g2 + .0722 * b; };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
    check(ratio(aa.chip, 'rgb(34,26,66)') >= 4.5 && ratio(aa.head, 'rgb(34,26,66)') >= 4.5, `${tag}: chips and group headings are AA on the dark glass (${ratio(aa.chip, 'rgb(34,26,66)').toFixed(1)}:1, ${ratio(aa.head, 'rgb(34,26,66)').toFixed(1)}:1)`);
    check(aa.minH >= 32 && !aa.hscroll, `${tag}: chips are tap-sized and the groups stay inside the screen`);
    check(errors.length === 0, `${tag}: no script errors ${errors.join(' | ')}`);
    if (vp.width === 390 && theme === 'day') {
      // jump chip: moves focus to the group heading and scrolls there
      await page.click('[data-lg-jump="devotion"]');
      await page.waitForTimeout(700);
      const j = await page.evaluate(() => ({ focus: document.activeElement && document.activeElement.textContent, top: Math.round(document.querySelector('#pLgDevotion').getBoundingClientRect().top) }));
      check(j.focus === 'Devotions' && j.top < 300, `jump chip: Devotions chip scrolls to the Devotions heading and moves focus there (top ${j.top}px)`);
      // playing a recording still works from its group
      await page.click('#pLgPrayerL button.p-row'); await page.waitForTimeout(200);
      check(await page.evaluate(() => document.querySelector('#pLgPrayerL button.p-row').classList.contains('now') && !document.querySelector('#pGn .p-pp').innerHTML.includes('M8 5l11 7')), 'a prayer row plays, and the story rows keep their chevron');
    }
    await context.close();
  }
  // C: reduced motion: the jump scroll is instant.
  {
    const { context, page } = await open(posts, { width: 390, height: 844 }, { reduced: true });
    await page.click('[data-lg-jump="devotion"]');
    await page.waitForTimeout(80);
    check(await page.evaluate(() => document.querySelector('#pLgDevotion').getBoundingClientRect().top < 300), 'reduced motion: the jump chip scrolls straight away, without smooth scrolling');
    await context.close();
  }
  // D: only audio devotions (and the stories): Devotions switches on by itself, Prayers stays hidden.
  {
    const { context, page } = await open([audio('d1', 'God sees the heart', 'Devotion'), audio('d2', 'Keep building', 'Devotion')]);
    const s = await state(page);
    check(s.shown.join() === 'story,devotion' && s.nav && s.nav.join() === 'Bedtime stories,Devotions' && s.rows['#pLgDevotionL'].length === 3, 'two new audio devotions: Devotions appears by itself, Prayers stays hidden');
    await context.close();
  }
  // E: static HTML: Bedtime stories is in the page before the app starts, no empty group headings are visible.
  {
    const raw = await (await fetch(base + '/listen')).text();
    check(/<div class="p-gn p-lg" id="pGnWrap" data-lg="story"><h2 class="p-sec" id="pGnTitle">Bedtime stories<\/h2>/.test(raw) && /id="pLgPrayer" data-lg="prayer" hidden/.test(raw) && /id="pLgDevotion" data-lg="devotion" hidden/.test(raw), '/listen HTML: Bedtime stories is written in, Prayers and Devotions start hidden');
    check(/<nav class="p-lgnav glass glass--dark" id="pLgNav" aria-label="Jump to a group" hidden>/.test(raw), '/listen HTML: the jump chips start hidden');
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
