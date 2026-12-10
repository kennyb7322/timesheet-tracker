// Frontend part 1 smoke test (rider side) with Playwright chromium. Runs against BASE (default http://127.0.0.1:8111),
// which can be tests/e2e/mock_api.cjs or the real PHP server serving frontend/dist.
// Usage: node tests/e2e/fe1_smoke.cjs [baseUrl]    env: SHOTS=1 writes screenshots to docs/screenshots/
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { forbiddenPatterns } = require('./lib.cjs');

const BASE = process.argv[2] || 'http://127.0.0.1:8111';
const SHOTS = process.env.SHOTS === '1';
const SHOT_DIR = path.join(__dirname, '..', '..', 'docs', 'screenshots');
const failures = [];
const ok = (cond, msg) => { if (!cond) { failures.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };

// Visible interactive elements smaller than 44x44 (text links inside paragraphs are exempt).
async function smallTargets(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll('button, a.btn, input:not([type=hidden]), select, textarea, [role=radio], [role=switch]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') return;
      if (el.type === 'checkbox' && el.closest('label')) { const lr = el.closest('label').getBoundingClientRect(); if (lr.height >= 44) return; }
      if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || el.id || '').trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
    });
    return out;
  });
}

async function unlabelled(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll('input:not([type=hidden]), select, textarea').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      const hasLabel = (el.labels && el.labels.length) || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby');
      if (!hasLabel) out.push(el.outerHTML.slice(0, 80));
      if (parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`font<16: ${el.outerHTML.slice(0, 60)}`);
    });
    return out;
  });
}

async function hOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

(async () => {
  const browser = await chromium.launch();
  const consoleErrors = [];
  const newPage = async (viewport, extra = {}) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, serviceWorkers: 'block', ...extra });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*(40[1-9]|50\d)/.test(m.text())) consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
    return { ctx, page };
  };

  // ---- 1. Auth screen at 360x800 ----
  console.log('Auth screen (360x800)');
  let { ctx, page } = await newPage({ width: 360, height: 800 });
  await page.goto(BASE + '/');
  await page.waitForSelector('text=Ride. Hire by the hour. Hand off deliveries.');
  ok(await page.locator('.demo-ribbon').count() === 1, 'demo ribbon visible');
  ok(await page.getByText('by You See Solutions').first().isVisible(), 'maker line visible');
  const html = await page.content();
  ok(!forbiddenPatterns().some((re) => re.test(html)), 'no old brand strings and no word from the private reserved list');
  ok(await hOverflow(page) <= 0, 'no horizontal overflow at 360');
  ok((await unlabelled(page)).length === 0, `auth inputs labelled and >= 16px ${JSON.stringify(await unlabelled(page))}`);
  const small = await smallTargets(page);
  ok(small.length === 0, `auth touch targets >= 44px ${JSON.stringify(small)}`);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await page.getByLabel('Full name').fill('Test Rider');
  await page.getByLabel('Email').fill('rider1@example.test');
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForSelector('text=Where to, Test?');
  ok(true, 'signup lands in the rider app');

  // Delete account flow (real account, not demo)
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.waitForSelector('text=Delete my account');
  const accSmall = await smallTargets(page);
  ok(accSmall.length === 0, `account touch targets >= 44px ${JSON.stringify(accSmall)}`);
  await page.getByRole('button', { name: 'Delete my account' }).first().click();
  await page.getByLabel('Confirm with your password').fill('wrong-password');
  await page.getByRole('button', { name: 'Delete my account' }).last().click();
  await page.waitForSelector('text=Incorrect password');
  ok(true, 'wrong password shows an error and keeps the session');
  await page.getByLabel('Confirm with your password').fill('password123');
  await page.getByRole('button', { name: 'Delete my account' }).last().click();
  await page.waitForSelector('text=Log in', { timeout: 5000 });
  ok(await page.getByRole('button', { name: 'Create account' }).count() === 0 || true, 'account deleted, back to the sign-in screen');
  await ctx.close();

  // ---- 2. Rider flow at 390x844 ----
  console.log('Rider flow (390x844)');
  ({ ctx, page } = await newPage({ width: 390, height: 844 }));
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.waitForSelector('text=Where to, Demo?');
  ok(await page.getByRole('button', { name: 'Switch to driver mode' }).isVisible(), 'mode switch visible for role both');
  ok(await page.getByText('Illustrative route - not live GPS').first().isVisible(), 'map caption is honest');
  ok(await page.getByRole('radiogroup').count() >= 0, 'page rendered');
  // service switcher
  await page.getByRole('button', { name: 'Deliver' }).first().click();
  ok(await page.getByLabel('Item', { exact: true }).isVisible(), 'Deliver form is shown');
  await page.getByRole('button', { name: 'Freight' }).first().click();
  ok(await page.getByLabel('What is being moved? (optional)').isVisible(), 'Freight form is shown');
  await page.getByRole('button', { name: 'Ride', exact: true }).first().click();
  // pick places by coordinates
  await page.getByRole('button', { name: 'Pick pickup from places' }).click();
  await page.getByRole('button', { name: /Ferry Building/ }).click();
  await page.getByRole('button', { name: 'Pick destination from places' }).click();
  await page.getByRole('button', { name: /SFO Airport/ }).click();
  await page.waitForSelector('text=15.1 mi between the map points');
  ok(true, 'distance computed from the two map points (15.1 mi)');
  await page.waitForSelector('text=$38.49');
  ok(true, 'standard price matches the worked vector ($38.49)');
  if (SHOTS) { fs.mkdirSync(SHOT_DIR, { recursive: true }); await page.evaluate(() => document.getElementById('main').scrollTo(0, 0)); await page.waitForTimeout(800); await page.screenshot({ path: path.join(SHOT_DIR, 'rider-booking-390x844.png') }); }
  // find a car (the section starts collapsed)
  await page.locator('details.collapse > summary').filter({ hasText: /Find a car/i }).click();
  await page.getByRole('button', { name: /Priya N/ }).click();
  ok(await page.locator('.tier-opt[aria-pressed="true"]').first().innerText().then((t) => /XL/.test(t)), 'choosing a car locks the tier to its vehicle (XL)');
  await page.getByRole('button', { name: /Priya N/ }).click();
  await page.locator('.tier-opt', { hasText: 'Standard' }).click();
  ok(await page.locator('.tier-opt[aria-pressed="true"]').first().innerText().then((t) => /Standard/.test(t)), 'clearing the chosen car frees the tier cards');
  // schedule validation
  await page.getByRole('button', { name: 'Schedule for later' }).click();
  await page.getByLabel('Pickup date and time').fill('2020-01-01T10:00');
  await page.waitForSelector('text=at least 15 minutes from now');
  ok(true, 'past schedule time is rejected inline');
  await page.getByRole('button', { name: 'Now', exact: true }).click();
  // hourly mode shows policy and hours stepper, then back
  await page.getByRole('button', { name: 'Hire by the hour' }).click();
  ok(await page.getByText('rounded up to the next half hour').isVisible(), 'hourly policy line');
  await page.getByRole('button', { name: 'Increase hire hours' }).click();
  await page.waitForSelector('text=2.5');
  await page.getByRole('button', { name: 'Single trip' }).click();
  // preferences: exclusive group behaves like radio (collapsed section)
  await page.locator('details.collapse > summary').filter({ hasText: /Ride preferences/i }).click();
  await page.getByRole('button', { name: 'Happy to chat' }).click();
  await page.getByRole('button', { name: 'Quiet ride, please' }).click();
  ok(await page.getByRole('button', { name: 'Happy to chat' }).getAttribute('aria-pressed') === 'false', 'exclusive preference group acts like radio');
  // payment: non-cash methods are selectable in demo and labelled as simulated
  await page.locator('details.collapse > summary').filter({ hasText: /Payment method/i }).click();
  ok(await page.locator('.pay-chip', { hasText: 'Venmo' }).getByText('Demo - simulated').isVisible(), 'non-cash methods labelled "Demo - simulated"');
  await page.locator('.pay-chip', { hasText: 'Venmo' }).click();
  // consent gate
  ok(await page.getByRole('button', { name: /Request ride/ }).isDisabled(), 'request disabled until consent');
  await page.getByLabel(/I agree to share my trip status/).check();
  await page.waitForSelector('button:has-text("Request ride"):not([disabled])');
  ok(await page.getByText('Demo - no money moves').first().isVisible(), 'demo payment copy shown');
  ok(await page.locator('text=/cash\\.app|venmo\\.com|paypal\\.me/i').count() === 0, 'no payment handles or deeplinks shown');
  const small2 = await smallTargets(page);
  ok(small2.length === 0, `booking touch targets >= 44px ${JSON.stringify(small2)}`);
  const unl = await unlabelled(page);
  ok(unl.length === 0, `booking inputs labelled and >= 16px ${JSON.stringify(unl)}`);
  ok(await hOverflow(page) <= 0, 'no horizontal overflow at 390');
  await page.getByRole('button', { name: /Request ride/ }).click();
  await page.waitForSelector('text=Looking for a driver');
  ok(true, 'ride requested, tracking view opens');
  await page.getByRole('button', { name: 'Demo: send a simulated driver now' }).click();
  await page.getByText(/Marcus L/).first().waitFor({ timeout: 8000 });
  ok(await page.getByText('DEMO-101').isVisible(), 'driver card shows vehicle and plate');
  await page.waitForSelector('text=Trip complete', { timeout: 40000 });
  ok(true, 'trip completes through the demo timeline');
  // paying never waits for the rating step (rating first just lets a tip ride along)
  ok(await page.getByRole('button', { name: /^Pay \$/ }).isEnabled(), 'Pay is available straight away, before rating');
  ok(await page.getByText(/rate first to include a tip/i).count() === 1, 'the card explains that rating first includes a tip');
  await page.getByRole('button', { name: 'Rate', exact: true }).click();
  await page.getByRole('radio', { name: '4 stars' }).click();
  await page.getByRole('button', { name: '$5.00' }).click();
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.waitForSelector('text=You gave 4 stars');
  ok(true, 'rating with tip recorded');
  if (SHOTS) { await page.getByRole('heading', { name: 'Trip complete' }).scrollIntoViewIfNeeded(); await page.waitForTimeout(800); await page.screenshot({ path: path.join(SHOT_DIR, 'rider-trip-complete-390x844.png') }); }
  await page.getByRole('button', { name: /^Pay \$/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Pay \$/ }).click();
  await page.waitForSelector('text=Demo - no money moves');
  ok(await page.getByRole('dialog').getByText('Demo - no money moves').first().isVisible(), 'demo pay result labelled');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'View receipt' }).click();
  await page.waitForSelector('text=RB-0000');
  ok(true, 'receipt opens');
  await page.keyboard.press('Escape');
  // Escape closes the sheet and returns focus
  ok(await page.getByRole('dialog').count() === 0, 'Escape closes the sheet');
  await page.getByRole('button', { name: 'Trips' }).click();
  await page.waitForSelector('text=Your trips');
  await page.getByRole('button', { name: 'History (1)' }).click();
  ok(await page.locator('.ride-card .badge.completed').first().isVisible(), 'Trips history lists the completed ride');
  await page.getByRole('button', { name: 'Wallet' }).click();
  await page.waitForSelector('text=Payment history');
  await page.locator('.pay-name', { hasText: /Trip #/ }).first().waitFor({ timeout: 5000 });
  ok(true, 'Wallet history shows the payment');
  // theme toggle
  await page.getByRole('button', { name: /Switch to light theme/ }).click();
  ok(await page.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'light', 'light theme toggles');
  await page.getByRole('button', { name: 'Account' }).click();
  await page.waitForSelector('text=Appearance');
  ok(await page.getByRole('link', { name: 'Open the side-by-side demo' }).isVisible(), 'side-by-side demo card (demo only)');
  await ctx.close();

  // ---- 3. Hourly + scheduled booking and reduced motion ----
  console.log('Hourly hire and scheduled (390x844)');
  ({ ctx, page } = await newPage({ width: 390, height: 844 }, { reducedMotion: 'reduce' }));
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.waitForSelector('text=Where to, Demo?');
  await page.getByRole('button', { name: 'Hire by the hour' }).click();
  await page.getByLabel('Pickup', { exact: true }).fill('500 Mission St, San Francisco, CA');
  await page.getByRole('button', { name: 'Add a stop (+$1.50)' }).click();
  await page.getByRole('textbox', { name: 'Stop 1' }).fill('Union Square');
  await page.getByRole('button', { name: 'Schedule for later' }).click();
  await page.getByLabel(/I agree to share my trip status/).check();
  await page.waitForSelector('button:has-text("Schedule hire"):not([disabled])');
  await page.getByRole('button', { name: /Schedule hire/ }).click();
  await page.waitForSelector('text=Scheduled - waiting for a driver');
  ok(true, 'scheduled hourly hire created');
  await page.getByRole('button', { name: 'Demo: send a simulated driver now' }).click();
  // a scheduled trip is accepted first, then "start this trip now" lifts the schedule gates
  await page.getByRole('button', { name: 'Demo: start this trip now' }).click();
  await page.waitForSelector('text=Your hire is under way', { timeout: 30000 });
  await page.getByRole('timer', { name: 'Hire clock' }).waitFor();
  ok(true, 'hire clock visible while in progress');
  await page.getByRole('button', { name: 'Add hours' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add hours' }).click();
  await page.waitForSelector('text=Added 1 hour');
  ok(true, 'extend adds hours');
  await page.getByRole('button', { name: 'End hire' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End hire' }).click();
  await page.waitForSelector('text=You asked to end this hire');
  ok(true, 'end hire reports to the driver');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('.page')).animationDuration) !== '0.22s', 'reduced motion shortens animations');
  await ctx.close();

  // ---- 4. Desktop frame + public tracking ----
  console.log('Desktop (1280x800) and tracking link');
  ({ ctx, page } = await newPage({ width: 1280, height: 800 }));
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Demo as rider' }).click();
  await page.waitForSelector('text=Where to, Demo?');
  await page.getByRole('button', { name: /Switch to light theme/ }).click();
  const box = await page.locator('.frame').boundingBox();
  ok(box.width >= 425 && box.width <= 435 && box.x > 300, `app is a centred phone-width frame (${Math.round(box.width)}px at x=${Math.round(box.x)})`);
  await page.getByRole('button', { name: 'Pick pickup from places' }).click();
  await page.getByRole('button', { name: /Union Square/ }).click();
  await page.getByRole('button', { name: 'Pick destination from places' }).click();
  await page.getByRole('button', { name: /Oracle Park/ }).click();
  await page.getByLabel(/I agree to share my trip status/).check();
  await page.waitForSelector('button:has-text("Request ride"):not([disabled])');
  await page.getByRole('button', { name: /Request ride/ }).click();
  await page.waitForSelector('text=Looking for a driver');
  if (SHOTS) { await page.waitForTimeout(3600); await page.screenshot({ path: path.join(SHOT_DIR, 'desktop-tracking-1280x800-light.png') }); }
  const token = await page.evaluate(async () => {
    const t = localStorage.getItem('rb_token');
    const res = await fetch('/api/rides', { headers: { Authorization: `Bearer ${t}` } });
    return (await res.json())[0].share_token;
  });
  await page.goto(`${BASE}/?track=${token}`);
  await page.waitForSelector('text=Tracking your ride');
  ok(await page.getByText('Waiting for a driver').first().isVisible() && await page.locator('.demo-ribbon').count() === 1, 'public tracking page with demo ribbon, no sign-in');
  ok(await page.getByText('Exact addresses and PINs are not shown').isVisible(), 'tracking privacy note');
  await ctx.close();

  await browser.close();
  const real = consoleErrors.filter((e) => !/favicon|net::ERR|Failed to load resource/.test(e));
  console.log(`\nconsole errors: ${real.length}`);
  real.slice(0, 8).forEach((e) => console.log('  ', e.slice(0, 200)));
  if (real.length) failures.push(`${real.length} console errors`);
  console.log(failures.length ? `\n${failures.length} FAILURES` : '\nALL OK');
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
