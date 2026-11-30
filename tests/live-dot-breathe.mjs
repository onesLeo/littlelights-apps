// Home LIVE pill: the dot breathes slowly (a calm 2.5s ease-in-out loop that never flashes), and stays still in
// calm mode and with prefers-reduced-motion. Run: npm test
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import '../tests/support/no-live-db.mjs';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';

let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }

// ---- the CSS itself ----
const css = await readFile(new URL('../css/app.css', import.meta.url), 'utf8');
const kf = (name) => (css.match(new RegExp('@keyframes ' + name + ' \\{(.*)\\}\\s*\\n'))?.[1] || '');
const props = (body) => [...new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]))].sort();
check(props(kf('p-live-core')).join() === 'opacity', 'dot keyframes only change opacity');
check(props(kf('p-live-glow')).join() === 'opacity,transform', 'glow keyframes only change opacity and transform (no box-shadow, no hard on/off)');
const scales = [...kf('p-live-glow').matchAll(/scale\(([\d.]+)\)/g)].map((m) => +m[1]);
check(Math.max(...scales) <= 1.08 && Math.min(...scales) >= 1, `glow scale stays between 1 and 1.08 (${scales.join(', ')})`);
const opac = [...(kf('p-live-core') + kf('p-live-glow')).matchAll(/opacity:\s*([\d.]+)/g)].map((m) => +m[1]);
check(Math.min(...opac) >= 0.25 && Math.max(...opac) <= 1, `opacity never goes to 0 (${Math.min(...opac)} to ${Math.max(...opac)})`);
check(!/@keyframes p-live-pulse/.test(css), 'the old expanding-ring pulse is gone');
check(/@media \(prefers-reduced-motion: no-preference\) \{\s*\n\s*\.p-app:not\(\.calm\) \.p-live-dot/.test(css), 'the animation only exists with no-preference motion and outside calm mode');

// ---- in the browser ----
execFileSync(process.execPath, [new URL('../scripts/build-pages.mjs', import.meta.url).pathname], { stdio: 'ignore', env: { ...process.env, PRERENDER_STUDIO: '0' } });
const server = await serve(0, { root: 'dist', headers: true });
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
async function open({ theme = 'day', calm = false, reduced = false, viewport = { width: 390, height: 844 } } = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...(reduced ? { reducedMotion: 'reduce' } : {}) });
  await context.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.LL_CONFIG = {};' }));
  await context.route(/fonts\.(googleapis|gstatic)\.com|play\.google\.com/, (r) => r.abort());
  await context.route(/supabase\.co/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await context.addInitScript(({ theme, calm }) => { localStorage.setItem('ll.theme', theme); if (calm) localStorage.setItem('ll.calm', '1'); }, { theme, calm });
  const page = await context.newPage();
  await page.goto(base); await page.waitForSelector('#app[data-ready]');
  return { context, page };
}
const read = (page) => page.evaluate(() => [...document.querySelectorAll('.p-live-dot')].map((d) => {
  const a = getComputedStyle(d), b = getComputedStyle(d, '::before');
  return { name: a.animationName, dur: a.animationDuration, ease: a.animationTimingFunction, iter: a.animationIterationCount, bname: b.animationName, bdur: b.animationDuration, bease: b.animationTimingFunction, biter: b.animationIterationCount, bcontent: b.content, shadow: a.boxShadow, vis: d.getClientRects().length > 0 };
}));
for (const theme of ['day', 'night']) {
  const { context, page } = await open({ theme });
  const all = await read(page); const d = all.find((x) => x.vis) || all[0];
  check(d.name === 'p-live-core' && d.dur === '2.5s' && d.ease === 'ease-in-out' && d.iter === 'infinite', `${theme}: the dot loops 2.5s ease-in-out, infinite (${d.name} ${d.dur} ${d.ease} ${d.iter})`);
  check(d.bname === 'p-live-glow' && d.bdur === '2.5s' && d.bease === 'ease-in-out' && d.biter === 'infinite' && d.bcontent !== 'none', `${theme}: the glow behind the dot loops 2.5s ease-in-out, infinite`);
  check(d.shadow === 'none', `${theme}: box-shadow is not animated (the glow is a separate layer)`);
  await context.close();
}
{
  const { context, page } = await open({ calm: true });
  const all = await read(page);
  check(all.every((d) => d.name === 'none' && d.bname === 'none' && d.shadow !== 'none'), 'calm mode: the dot and glow are still (static glow kept)');
  await context.close();
}
{
  const { context, page } = await open({ reduced: true });
  const all = await read(page);
  check(all.every((d) => d.name === 'none' && d.bname === 'none' && d.shadow !== 'none'), 'prefers-reduced-motion: the dot and glow are still (static glow kept)');
  await context.close();
}
await browser.close(); server.close();
if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nAll checks passed');
