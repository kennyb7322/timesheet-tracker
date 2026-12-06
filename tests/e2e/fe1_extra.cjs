// Frontend part 1 extra checks: PWA offline shell, install prompt, token namespace, 401 handling, Stripe return, contrast audit, 360px layout.
// Usage: node tests/e2e/fe1_extra.cjs [baseUrl]   (needs the mock or the real server on that URL)
const { chromium } = require('playwright');

const BASE = process.argv[2] || 'http://127.0.0.1:8111';
const failures = [];
const ok = (cond, msg) => { if (!cond) { failures.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };

// WCAG contrast of every visible text element against its effective background.
async function contrastIssues(page) {
  return page.evaluate(() => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.backgroundImage && cs.backgroundImage.includes('gradient')) { const m = cs.backgroundImage.match(/rgba?\([^)]+\)/); if (m) return parse(m[0]); }
        const c = parse(cs.backgroundColor);
        if (c && c.a > 0.5) return c;
      }
      return { r: 255, g: 255, b: 255 };
    };
    const out = [];
    const seen = new Set();
    document.querySelectorAll('body *').forEach((el) => {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) return;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || el.closest('svg')) return;
      if (el.closest('.demo-ribbon')) return;
      const fg = parse(cs.color); const bg = bgOf(el);
      if (!fg) return;
      const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
      const size = parseFloat(cs.fontSize); const bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const disabled = el.closest('button:disabled, input:disabled, [aria-disabled="true"]');
      if (ratio < need && !disabled) {
        const key = `${el.tagName}.${el.className}:${el.textContent.trim().slice(0, 24)}`;
        if (!seen.has(key)) { seen.add(key); out.push(`${ratio.toFixed(2)} < ${need} ${key}`); }
      }
    });
    return out;
  });
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const mk = async (viewport, opts = {}) => {
    const ctx = await browser.newContext({ viewport, ...opts });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
    return { ctx, page };
  };

  console.log('Contrast (both themes)');
  let { ctx, page } = await mk({ width: 390, height: 844 }, { serviceWorkers: 'block' });
  await page.goto(BASE + '/');
  await page.waitForSelector('text=Demo as rider');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); localStorage.setItem('rb_theme', t); }, theme);
    const bad = await contrastIssues(page);
    ok(bad.length === 0, `auth contrast ${theme} ${JSON.stringify(bad.slice(0, 6))}`);
  }
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.waitForSelector('text=Where to, Demo?');
  await page.getByRole('button', { name: 'Pick pickup from places' }).click();
  await page.getByRole('button', { name: /Ferry Building/ }).click();
  await page.getByRole('button', { name: 'Pick destination from places' }).click();
  await page.getByRole('button', { name: /SFO Airport/ }).click();
  await page.waitForSelector('text=$38.49');
  await page.waitForTimeout(400);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme);
    const bad = await contrastIssues(page);
    ok(bad.length === 0, `booking contrast ${theme} ${JSON.stringify(bad.slice(0, 8))}`);
  }
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.waitForSelector('text=Appearance');
  await page.waitForTimeout(400);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme);
    const bad = await contrastIssues(page);
    ok(bad.length === 0, `account contrast ${theme} ${JSON.stringify(bad.slice(0, 8))}`);
  }

  console.log('360x800 layout');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: 'Ride', exact: true }).click();
  await page.waitForSelector('text=Where to, Demo?');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'booking has no horizontal scroll at 360');
  const hdr = await page.locator('.app-header').boundingBox();
  ok(hdr.height < 80, `header stays one line at 360 (${Math.round(hdr.height)}px)`);
  await page.getByLabel(/I agree to share my trip status/).check();
  await page.waitForSelector('button:has-text("Request ride"):not([disabled])');
  await page.getByRole('button', { name: /Request ride/ }).click();
  await page.waitForSelector('text=Looking for a driver');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'tracking has no horizontal scroll at 360');
  const bad = await contrastIssues(page);
  ok(bad.length === 0, `tracking contrast ${JSON.stringify(bad.slice(0, 8))}`);

  console.log('Token namespace, 401 handling, Stripe return');
  const token = await page.evaluate(() => localStorage.getItem('rb_token'));
  ok(!!token, 'token stored under rb_token');
  const rideId = await page.evaluate(async (t) => (await (await fetch('/api/rides', { headers: { Authorization: `Bearer ${t}` } })).json())[0].id, token);
  await page.goto(`${BASE}/?paid=${rideId}&session_id=cs_test_123`);
  await page.waitForSelector('text=Payment confirmed', { timeout: 6000 }).catch(() => {});
  ok(await page.getByText('Payment confirmed').count() > 0 || await page.getByText('Trip #' + rideId).count() > 0, 'Stripe return confirms once and opens the trip');
  ok(!(await page.url()).includes('session_id'), 'return parameters are stripped from the URL');
  await page.evaluate(() => localStorage.setItem('rb_token', 'garbage.token'));
  await page.goto(BASE + '/');
  await page.waitForSelector('text=Your session ended');
  ok(true, 'an invalid token returns to sign-in with an explanation');
  await page.goto(BASE + '/?as=driver');
  await page.waitForSelector('text=Online', { timeout: 8000 }).catch(() => {});
  ok(await page.evaluate(() => !!localStorage.getItem('rb_token.driver')), '?as=driver silently signs in under rb_token.driver (demo)');
  ok(await page.getByText('Driver', { exact: true }).first().isVisible(), 'driver mode starts for ?as=driver');
  ok(await page.getByRole('button', { name: 'Earnings' }).isVisible(), 'driver tabs render');
  await ctx.close();

  console.log('Install prompt');
  ({ ctx, page } = await mk({ width: 390, height: 844 }, { serviceWorkers: 'block' }));
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.waitForSelector('text=Where to, Demo?');
  await page.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = () => Promise.resolve(); e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e); });
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  ok(await page.getByRole('button', { name: 'Install app' }).first().isVisible(), 'install card appears after beforeinstallprompt');
  await ctx.close();
  ({ ctx, page } = await mk({ width: 390, height: 844 }, { serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1' }));
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.waitForSelector('text=Where to, Demo?');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: 'How to install' }).first().click();
  ok(await page.getByText('Add to Home Screen').first().isVisible(), 'iOS instruction sheet shows Share -> Add to Home Screen');
  await ctx.close();

  console.log('Offline shell');
  ({ ctx, page } = await mk({ width: 390, height: 844 }, { serviceWorkers: 'allow' }));
  await page.goto(BASE + '/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 8000 });
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('text=Ride. Hire by the hour. Hand off deliveries.', { timeout: 8000 });
  ok(true, 'app shell loads offline from the service worker');
  ok(await page.getByText('You are offline').isVisible(), 'offline banner shown');
  const apiCached = await page.evaluate(async () => { try { await fetch('/api/health'); return true; } catch { return false; } });
  ok(!apiCached, '/api is never served from the cache');
  const manifest = await (await ctx.request.get(BASE + '/manifest.webmanifest').catch(() => null))?.json().catch(() => null);
  await ctx.setOffline(false);
  const m = await (await ctx.request.get(BASE + '/manifest.webmanifest')).json();
  ok(m.name === 'RideshareB' && m.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512') && m.icons.some((i) => i.sizes === '192x192'), 'manifest has name and 192/512/maskable icons');
  ok(m.shortcuts.length === 2 && m.display === 'standalone', 'manifest shortcuts and standalone display');
  void manifest;
  await ctx.close();

  await browser.close();
  console.log(`\npage errors: ${errors.length}`);
  errors.slice(0, 6).forEach((e) => console.log('  ', e.slice(0, 200)));
  if (errors.length) failures.push('page errors');
  console.log(failures.length ? `\n${failures.length} FAILURES` : '\nALL OK');
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
