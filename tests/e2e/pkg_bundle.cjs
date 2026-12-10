// Browser check of the assembled Hostinger bundle (CommonJS, Playwright). Run through tests/run_bundle.sh.
//   A. static facts over HTTP: no inline scripts (the CSP forbids them), manifest and icons, brand strings, API health
//   B. the app and demo.html in a browser with the EXACT response headers from the bundle's .htaccess injected
//      (php -S ignores .htaccess, so Playwright adds them): no CSP violation, no console error, demo ribbon, framed pages load
//   C. the service worker: registers, precaches the shell, serves it offline, never caches /api
// Environment: BASE (server URL, default http://127.0.0.1:8121), BUNDLE (bundle directory, default dist-hostinger), VP=WxH.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = (process.env.BASE || process.argv[2] || 'http://127.0.0.1:8121').replace(/\/$/, '');
const BUNDLE = path.resolve(process.env.BUNDLE || path.join(__dirname, '..', '..', 'dist-hostinger'));
const [W, H] = (process.env.VP || '390x844').split('x').map(Number);
const failures = [];
const ok = (cond, msg) => { if (!cond) { failures.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };
const step = (n) => console.log(`\n${n}`);

// ---- the headers the web server would add, read from the bundle's .htaccess ----
function htaccessHeaders() {
  const text = fs.readFileSync(path.join(BUNDLE, '.htaccess'), 'utf8');
  const out = {};
  for (const m of text.matchAll(/^Header always set ([A-Za-z-]+) "([^"]*)"\s*$/gm)) out[m[1].toLowerCase()] = m[2];
  return out;
}

// Plain http client (one connection per request): Node's fetch trips over php -S closing keep-alive sockets.
function get(p) {
  return new Promise((resolve, reject) => {
    http.get(BASE + p, { agent: false, headers: { Connection: 'close' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', text: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}
const fetchText = (p) => get(p);

async function partA() {
  step('A. static facts');
  const hdr = htaccessHeaders();
  ok(!!hdr['content-security-policy'] && hdr['content-security-policy'].startsWith("default-src 'self'; script-src 'self'"), '.htaccess carries the CSP');
  for (const page of ['/', '/demo.html', '/privacy.html']) {
    const r = await fetchText(page);
    ok(r.status === 200 && /text\/html/.test(r.type), `${page} is served as HTML`);
    const inline = [...r.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\bsrc=/.test(m[1]) && m[2].trim() !== '');
    ok(inline.length === 0, `${page} has no inline script (script-src 'self' would block it)`);
    ok(!/\son[a-z]+\s*=\s*["']/i.test(r.text), `${page} has no inline event handler attributes`);
  }
  const idx = await fetchText('/');
  ok(/RideshareB/.test(idx.text) && /You See Solutions/.test(idx.text) && /Ride\. Hire by the hour\. Hand off deliveries\./.test(idx.text), 'index.html carries the product name, maker and tagline');
  const mf = await fetchText('/manifest.webmanifest');
  let manifest = {};
  try { manifest = JSON.parse(mf.text); } catch { /* reported below */ }
  ok(manifest.name === 'RideshareB' && manifest.start_url === '/' && manifest.scope === '/' && manifest.display === 'standalone', 'web manifest: name, start_url, scope, display');
  ok(manifest.description === 'Ride. Hire by the hour. Hand off deliveries.', 'web manifest: tagline as description');
  for (const icon of manifest.icons || []) {
    const r = await get(icon.src);
    ok(r.status === 200 && /image\/png/.test(r.type), `manifest icon ${icon.src} (${icon.sizes}, ${icon.purpose}) loads`);
  }
  const sw = await fetchText('/sw.js');
  ok(sw.status === 200 && /javascript/.test(sw.type), '/sw.js is served as JavaScript');
  const health = JSON.parse((await fetchText('/api/health')).text);
  ok(health.ok === true && health.demo === true && health.db === true, '/api/health: ok, db, demo');
  const methods = JSON.parse((await fetchText('/api/payments/methods')).text);
  const list = Array.isArray(methods) ? methods : Object.values(methods.methods || methods);
  const enabled = list.filter((m) => m.enabled).map((m) => m.key || m.id || m.method);
  ok(enabled.length === 1 && enabled[0] === 'cash', `payment methods in demo mode: only cash is enabled (${enabled.join(',')})`);
  ok(!/\$[a-z0-9._-]{3,}|@[a-z0-9.-]+\.[a-z]{2,}|cash\.app\/|venmo\.com\/|paypal\.me\//i.test(JSON.stringify(methods)), 'payment methods response shows no handle or payment link');
  const spa = await fetchText('/some/deep/link');
  ok(spa.status === 200 && /id="root"/.test(spa.text), 'an unknown path without extension falls back to the app shell');
  const gone = await get('/assets/does-not-exist.js');
  ok(gone.status === 404, 'a missing asset is a real 404');
}

async function partB(browser) {
  step(`B. app under the bundle's real headers (${W}x${H})`);
  const sec = htaccessHeaders();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, serviceWorkers: 'block' });
  await ctx.route('**/*', async (route) => {
    if (!route.request().url().startsWith(BASE)) return route.continue();
    const resp = await route.fetch();
    await route.fulfill({ response: resp, headers: { ...resp.headers(), ...sec } });
  });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} blocked ${e.blockedURI}`));
  });
  const errors = [];
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  const resp = await page.goto(BASE + '/');
  const h = resp.headers();
  ok(/default-src 'self'/.test(h['content-security-policy'] || ''), 'the page response carries the CSP');
  await page.getByRole('button', { name: 'Demo as rider' }).waitFor();
  ok(await page.getByRole('img', { name: 'Demo - no money moves' }).count() === 1, 'the Demo ribbon is shown');
  ok(await page.getByText('by You See Solutions').first().isVisible(), 'maker line "by You See Solutions" is visible');
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.getByRole('button', { name: /^Deliver/ }).first().waitFor();
  ok(true, 'demo sign-in works and the rider home loads');
  await page.getByRole('button', { name: /Switch to light theme/ }).click();
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'the theme toggle switches to light');
  const csp1 = await page.evaluate(() => window.__csp);
  ok(csp1.length === 0, 'no CSP violation in the app' + (csp1.length ? ': ' + csp1.join('; ') : ''));

  await page.goto(BASE + '/demo.html');
  await page.waitForFunction(() => document.querySelectorAll('iframe').length >= 2);
  const frames = page.frames().filter((f) => f !== page.mainFrame());
  let loaded = 0;
  for (const f of frames) {
    try { await f.getByRole('button', { name: /Demo - no money moves|Deliver|Online|Go online|Ride/ }).first().waitFor({ timeout: 15000 }); loaded++; } catch { /* counted below */ }
  }
  ok(frames.length >= 2 && loaded >= 2, `demo.html: both same-origin frames load under frame-src and X-Frame-Options (${loaded}/${frames.length})`);
  const csp2 = await page.evaluate(() => window.__csp);
  ok(csp2.length === 0, 'no CSP violation on demo.html' + (csp2.length ? ': ' + csp2.join('; ') : ''));

  await page.goto(BASE + '/privacy.html');
  ok(await page.getByRole('heading', { name: 'Privacy' }).isVisible(), 'privacy.html renders');
  ok(errors.length === 0, 'no console or page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  await ctx.close();
}

async function partC(browser) {
  step('C. service worker');
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Demo as rider' }).waitFor();
  const reg = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.ready;
    return { script: r.active && r.active.scriptURL, scope: r.scope };
  });
  ok(/\/sw\.js$/.test(reg.script || '') && reg.scope === BASE + '/', `the worker /sw.js is active with scope / (${reg.script})`);
  const cache = await page.evaluate(async () => {
    const names = await caches.keys();
    const out = [];
    for (const n of names) { const c = await caches.open(n); out.push(...(await c.keys()).map((r) => new URL(r.url).pathname)); }
    return { names, urls: out };
  });
  ok(cache.urls.length >= 10 && cache.urls.some((u) => u === '/index.html' || u === '/'), `the app shell is precached (${cache.urls.length} entries)`);
  ok(!cache.urls.some((u) => u.startsWith('/api/')), 'no /api URL is precached');
  ok(!cache.urls.some((u) => /demo\.html$/.test(u)), 'demo.html is not precached');
  await page.reload();
  await page.getByRole('button', { name: 'Demo as rider' }).waitFor();
  ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'after a reload the page is controlled by the worker');
  await ctx.setOffline(true);
  await page.reload();
  await page.locator('#root').waitFor();
  await page.waitForFunction(() => document.querySelector('#root') && document.querySelector('#root').children.length > 0);
  ok(true, 'offline: the app shell still loads');
  const api = await page.evaluate(() => fetch('/api/health').then(() => 'answered', () => 'failed'));
  ok(api === 'failed', 'offline: /api/health is not answered from a cache');
  await ctx.setOffline(false);
  const after = await page.evaluate(async () => {
    const names = await caches.keys();
    for (const n of names) { const c = await caches.open(n); for (const r of await c.keys()) if (new URL(r.url).pathname.startsWith('/api/')) return false; }
    return true;
  });
  ok(after, 'still no /api entry in any cache after using the app');
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await partA();
    await partB(browser);
    await partC(browser);
  } catch (e) {
    failures.push('unexpected error: ' + e.message);
    console.log('  FAIL unexpected error:', e.stack || e.message);
  }
  await browser.close();
  console.log(`\npkg_bundle: ${failures.length ? failures.length + ' FAILED' : 'all checks passed'}`);
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(failures.length ? 1 : 0);
})();
