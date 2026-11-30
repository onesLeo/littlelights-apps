// Tests, screenshots and local servers can never reach the LIVE database, /api/stat or /api/timing.
// Checks the shared guard (tests/support/no-live-db.mjs), that every Playwright file uses it, and the client/server rules.
// Run: npm test (builds dist/ first)
import { readdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { chromium } from 'playwright';
import { violations, blockedReads, resetGuard, setQuiet } from './support/no-live-db.mjs';
import * as stat from '../functions/api/stat.js';
import { serve } from '../scripts/serve.mjs';

let failures = 0;
function check(ok, label) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failures++; }

// ---- 1) every file that drives a browser uses the guard ----
const files = [];
for (const dir of ['tests', 'scripts', 'workers', 'lib']) {
  for (const f of await readdir(new URL(`../${dir}/`, import.meta.url)).catch(() => [])) if (/\.(m?js)$/.test(f)) files.push(`${dir}/${f}`);
}
const drivers = [];
for (const f of files) {
  const src = await readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  if (/['"](playwright|playwright-core|puppeteer|puppeteer-core)['"]/.test(src) && !/support\/no-live-db/.test(f)) drivers.push([f, /support\/no-live-db\.mjs['"]/.test(src)]);
}
check(drivers.length >= 25, `found ${drivers.length} files that drive a browser`);
check(drivers.every(([, ok]) => ok), 'every one of them imports tests/support/no-live-db.mjs' + (drivers.filter(([, ok]) => !ok).length ? ': missing in ' + drivers.filter(([, ok]) => !ok).map(([f]) => f).join(', ') : ''));
check(!drivers.some(([f]) => /puppeteer/.test(f)), 'no puppeteer script exists (it would need the same guard)');

// ---- 2) the guard blocks live requests, whatever the test does ----
const local = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>t</title>'); }).listen(0);
const base = `http://localhost:${local.address().port}/`;
setQuiet(true); // the next checks provoke violations on purpose
const browser = await chromium.launch();
const probe = (page, method, url) => page.evaluate(async ([m, u]) => { try { const r = await fetch(u, { method: m, body: m === 'GET' ? undefined : '{"p_post_id":"reel:x","p_event":"started"}', headers: { 'content-type': 'application/json' } }); return 'reached:' + r.status; } catch (e) { return 'blocked'; } }, [method, url]);
{
  const ctx = await browser.newContext();   // a test that forgot to stub anything
  const page = await ctx.newPage(); await page.goto(base);
  resetGuard();
  const urls = [['POST', 'https://svlvlmyugyadmehjwudm.supabase.co/rest/v1/rpc/increment_post_stat'], ['POST', 'https://littlesaltandlight.com/api/stat'], ['POST', 'https://www.littlesaltandlight.com/api/stat'], ['GET', 'https://littlesaltandlight.com/api/timing'], ['PATCH', 'https://abc.supabase.co/rest/v1/posts?id=eq.1']];
  const got = []; for (const [m, u] of urls) got.push(await probe(page, m, u));
  check(got.every((g) => g === 'blocked'), 'an unstubbed write to the live database, /api/stat or /api/timing never gets an answer (' + got.join(',') + ')');
  check(violations.length === urls.length && violations.some((v) => /increment_post_stat/.test(v)) && violations.some((v) => /api\/stat/.test(v)) && violations.some((v) => /api\/timing/.test(v)), 'each one is recorded as a violation (a test run that does this fails loudly) (' + violations.length + ')');
  resetGuard();
  check(await probe(page, 'GET', 'https://svlvlmyugyadmehjwudm.supabase.co/rest/v1/posts?select=id') === 'blocked' && violations.length === 0 && blockedReads.length === 1, 'reading the live database is blocked too (counted, not fatal)');
  check(await probe(page, 'POST', 'https://svlvlmyugyadmehjwudm.supabase.co/rest/v1/rpc/get_post_love_counts') === 'blocked' && violations.length === 0, 'a read-only get_* function is treated as a read');
  resetGuard();
  // a test's own stub still wins, and nothing is recorded
  await ctx.route('https://svlvlmyugyadmehjwudm.supabase.co/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  check(await probe(page, 'POST', 'https://svlvlmyugyadmehjwudm.supabase.co/rest/v1/rpc/increment_post_stat') === 'reached:200' && violations.length === 0, 'a test’s own stub answers first and is not a violation');
  // a route that lets the request go on still can't reach the internet (the browser can't resolve the live names)
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage(); await p2.goto(base); resetGuard();
  await ctx2.route('**/*', (r) => (/supabase|littlesaltandlight\.com/.test(r.request().url()) ? r.continue() : r.continue()));
  check(await probe(p2, 'POST', 'https://svlvlmyugyadmehjwudm.supabase.co/rest/v1/rpc/increment_post_stat') === 'blocked' && await probe(p2, 'POST', 'https://littlesaltandlight.com/api/stat') === 'blocked', 'even a route that continues cannot get out: the live names do not resolve in test browsers');
  const page3 = await browser.newPage(); await page3.goto(base);
  check(await probe(page3, 'POST', 'https://svlvlmyugyadmehjwudm.supabase.co/rest/v1/rpc/increment_post_stat') === 'blocked', 'browser.newPage() is guarded as well');
  await ctx.close(); await ctx2.close(); await page3.close();
  resetGuard();
}
local.close(); setQuiet(false);

// ---- 3) the app: a test server / headless browser never writes to the live database ----
execFileSync(process.execPath, [new URL('../scripts/build-pages.mjs', import.meta.url).pathname], { stdio: 'ignore', env: { ...process.env, PRERENDER_STUDIO: '0' } });
const server = await serve(0, { root: 'dist' });
const app = `http://localhost:${server.address().port}`;
{
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route(/fonts\.(googleapis|gstatic)\.com|play\.google\.com/, (r) => r.abort());
  const stats = [];
  await context.route('**/api/stat', (r) => { stats.push(r.request().postData()); r.fulfill({ status: 404, body: 'no function here' }); }); // like a local server with no Pages Functions
  const page = await context.newPage(); resetGuard();
  await page.goto(app + '/read/brave'); await page.waitForSelector('#app[data-ready]');
  const pol = await page.evaluate(() => ({ live: window.LL_countPolicy('littlesaltandlight.com', false), www: window.LL_countPolicy('www.littlesaltandlight.com', false), liveBot: window.LL_countPolicy('littlesaltandlight.com', true), local: window.LL_countPolicy('localhost', false), localBot: window.LL_countPolicy('localhost', true), preview: window.LL_countPolicy('feat-x.littlesaltandlight.pages.dev', false), lookalike: window.LL_countPolicy('littlesaltandlight.com.evil.test', false) }));
  check(pol.live.stat && pol.live.direct && pol.www.stat && pol.www.direct, 'policy: a real visitor on the live site counts (through /api/stat, with the old direct fallback)');
  check(!pol.liveBot.stat && !pol.liveBot.direct, 'policy: a script-driven browser (navigator.webdriver) on the live site never counts');
  check(pol.local.stat && !pol.local.direct && pol.localBot.stat && !pol.localBot.direct && pol.preview.stat && !pol.preview.direct && !pol.lookalike.direct, 'policy: localhost, previews and look-alike hosts may only use /api/stat, never the database directly');
  check(await page.evaluate(() => navigator.webdriver) === true, 'the test browser really reports navigator.webdriver');
  await page.evaluate(() => window.LL_countEvent('reel', 'the-last-straw', 'started'));
  await page.waitForTimeout(500);
  check(stats.length === 1 && /the-last-straw/.test(stats[0]), 'a count on a local server goes to same-origin /api/stat only');
  check(violations.length === 0 && !blockedReads.some((r) => /increment_post_stat/.test(r)), 'and when /api/stat answers 404 (no Pages Functions locally) it does NOT fall back to the live database');
  await context.close(); resetGuard();
}
{ // /api/stat itself ignores localhost
  const realFetch = globalThis.fetch; let calls = 0; globalThis.fetch = async () => { calls++; return new Response(null, { status: 204 }); };
  try {
    const post = (host) => stat.onRequestPost({ request: new Request(`https://${host}/api/stat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ post_id: 'reel:a', event: 'started' }) }) });
    const a = await post('localhost'), b = await post('127.0.0.1'), c = await post('feat-x.littlesaltandlight.pages.dev'), d = await post('littlesaltandlight.com.evil.test');
    check([a, b, c, d].every((r) => r.status === 204) && calls === 0, '/api/stat answers 204 and counts nothing for localhost, 127.0.0.1, previews and look-alike hosts');
    stat.resetHourlyRetry(); await post('littlesaltandlight.com'); await post('www.littlesaltandlight.com');
    check(calls === 2, '/api/stat still counts on the live host and www (stubbed fetch here, nothing sent)');
  } finally { globalThis.fetch = realFetch; }
}
await browser.close(); server.close();
if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall no-live-db checks passed');
