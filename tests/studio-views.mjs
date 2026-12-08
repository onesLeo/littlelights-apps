// Studio Posts list "Views": a bedtime story's page views (/listen/<slug>) are included, with its plays.
// Run: npm test
import '../tests/support/no-live-db.mjs';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';

const server = await serve(0);
const base = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();
const context = await browser.newContext({ serviceWorkers: 'block' });
await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
const page = await context.newPage();
let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }
await page.goto(base + 'studio/');
await page.waitForSelector('#signinForm');
const v = (I, p) => page.evaluate(([i, q]) => window.LL_postViews(i, q), [I, p]);
const I = {
  connected: true,
  pages: [{ path: '/listen/a-promise-of-a-baby-bedtime-story', views: 4 }, { path: '/read/brave', views: 5 }, { path: '/watch/the-morning-rush/', views: 2 }],
  plays: { 'story:a-promise-of-a-baby-bedtime-story': { started: 3 }, 'audio:evening-prayer': { started: 7 }, 'reel:the-morning-rush': { started: 9 } }
};
check(await v(I, { type: 'story', slug: 'a-promise-of-a-baby-bedtime-story' }) === 7, 'story: page views (4) plus plays (3)');
check(await v(I, { type: 'story', slug: 'god-with-us-bedtime-story' }) === 0, 'story with no views or plays shows 0 once Insights is connected');
check(await v({ connected: true, pages: [{ path: '/listen/x', views: 2 }], plays: {} }, { type: 'story', slug: 'x' }) === 2, 'story: page views alone are shown');
check(await v(I, { type: 'devotion', slug: 'brave' }) === 5 && await v(I, { type: 'reel', slug: 'the-morning-rush' }) === 2, 'devotion and reel: page views only, as before');
check(await v(I, { type: 'audio', slug: 'evening-prayer' }) === 7, 'audio has no page of its own, so its plays are shown, as before');
check(await v(null, { type: 'story', slug: 'x' }) === null && await v({ error: 'none' }, { type: 'story', slug: 'x' }) === null, 'no Insights yet: not known');
await browser.close(); server.close();
if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nstudio views: all checks passed');
