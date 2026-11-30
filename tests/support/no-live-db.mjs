// Safety net for every test, screenshot and render script that drives a browser: nothing may reach the LIVE site's data.
// Import it FIRST in any file that imports 'playwright' (tests/no-live-db.mjs checks that every one does):
//     import '../tests/support/no-live-db.mjs';      (from scripts/: '../tests/support/no-live-db.mjs')
// It patches Playwright's chromium/firefox/webkit so that every browser, context and page it hands out:
//   1. cannot resolve the live database (*.supabase.co) or the live site (littlesaltandlight.com, www.) at all
//      (Chromium --host-resolver-rules), so even a route that continues, a service worker or a popup can't get through; and
//   2. has a low-priority catch-all route (a test's own routes still win) that aborts any such request and records it:
//        - a write (POST/PUT/PATCH/DELETE, except the read-only get_* functions) or ANY request to the live site, /api/stat and
//          /api/timing included, is a VIOLATION: it is printed at once, and the process exits 1 when it ends;
//        - a read of the live database (GET/HEAD/OPTIONS) is blocked quietly and only counted (the app falls back to its built-in content).
// Tests that need the database answer for it with their own context.route(...) (that runs first), as they already do.
import { chromium, firefox, webkit } from 'playwright';

const DB = /^https?:\/\/([a-z0-9-]+\.)*supabase\.(co|in|net)(\/|:|$)/i;
const LIVE = /^https?:\/\/(www\.)?littlesaltandlight\.com(\/|:|$)/i;
export const violations = [];
export const blockedReads = [];
export let quiet = false;
export function setQuiet(on) { quiet = !!on; }   // only tests/no-live-db.mjs, which provokes violations on purpose
export function resetGuard() { violations.length = 0; blockedReads.length = 0; }

function classify(method, url) {
  const m = String(method || 'GET').toUpperCase();
  if (LIVE.test(url)) return 'violation';
  if (DB.test(url)) {
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return 'read';
    if (/\/rpc\/get_[a-z_]+/i.test(url)) return 'read'; // read-only functions called with POST
    return 'violation';
  }
  return '';
}

async function guardContext(ctx) {
  if (ctx.__noLiveDb) return ctx;
  ctx.__noLiveDb = true;
  // Registered first = lowest priority: a test's own routes (added later) answer before this one sees the request.
  await ctx.route((u) => DB.test(u.href) || LIVE.test(u.href), (route) => {
    const r = route.request(), kind = classify(r.method(), r.url());
    if (kind === 'violation') {
      const line = `${r.method()} ${r.url().slice(0, 140)}`;
      violations.push(line);
      if (!quiet) console.error(`\nFAIL LIVE-DB GUARD: a test tried to reach the live site or database: ${line}\n     Stub it with context.route(...) in the test.`);
    } else blockedReads.push(`${r.method()} ${r.url().slice(0, 140)}`);
    return route.abort('blockedbyclient');
  });
  return ctx;
}

function guardBrowser(browser) {
  if (browser.__noLiveDb) return browser;
  browser.__noLiveDb = true;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => guardContext(await newContext(...a));
  browser.newPage = async (...a) => {
    const ctx = await browser.newContext(...a), page = await ctx.newPage(), close = page.close.bind(page);
    page.close = async (o) => { await close(o); await ctx.close(); };
    return page;
  };
  return browser;
}

const RESOLVER = '--host-resolver-rules=MAP *.supabase.co ~NOTFOUND, MAP *.supabase.in ~NOTFOUND, MAP littlesaltandlight.com ~NOTFOUND, MAP www.littlesaltandlight.com ~NOTFOUND';
for (const type of [chromium, firefox, webkit]) {
  if (type.__noLiveDb) continue;
  type.__noLiveDb = true;
  const launch = type.launch.bind(type), persistent = type.launchPersistentContext.bind(type);
  type.launch = async (opts = {}) => {
    const args = type === chromium ? [...(opts.args || []), RESOLVER] : opts.args;
    return guardBrowser(await launch({ ...opts, ...(args ? { args } : {}) }));
  };
  type.launchPersistentContext = async (dir, opts = {}) => {
    const args = type === chromium ? [...(opts.args || []), RESOLVER] : opts.args;
    return guardContext(await persistent(dir, { ...opts, ...(args ? { args } : {}) }));
  };
}

process.on('exit', () => {
  if (blockedReads.length) console.log(`live-db guard: ${blockedReads.length} read(s) of the live database were blocked (the app used its built-in content)`);
  if (violations.length) { console.error(`live-db guard: ${violations.length} attempt(s) to reach the live site/database were blocked and FAIL this run`); process.exitCode = 1; }
});
