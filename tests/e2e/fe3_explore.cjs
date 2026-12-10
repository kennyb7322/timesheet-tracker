// Integration pass (UI): one fresh real sign-up walks through every rider and driver flow the way a person would, and every screen is
// checked for console errors, failed requests, overflow, small targets and contrast. Screenshots go to docs/screenshots/ (prefix x-).
//   ride Now, ride Later, hire by the hour with 2 stops, relay delivery watched to the end by the demo auto-driver (hand-off included),
//   public tracking link, driver mode (manual accept), fuel log, side-by-side demo.html.
// Usage: BASE=http://127.0.0.1:PORT VP=390x844 node tests/e2e/fe3_explore.cjs      (server in demo mode, RB_DEMO_SPEED>=5 recommended)
//        LIGHT=1 runs the same walk-through in the light theme (screenshots are prefixed xl- instead of x-)
const T = require('./lib.cjs');
const { ok, step, api } = T;
const LIGHT = !!process.env.LIGHT;
const shot = (page, name) => T.shot(page, LIGHT ? name.replace(/^x-/, 'xl-') : name);

const issues = [];        // network + console problems with the screen they happened on
let screen = 'start';
const watch = (page, who) => {
  page.on('response', (r) => {
    const s = r.status();
    const u = r.url().replace(T.BASE, '');
    if (s >= 400 && !/\/api\/(auth\/me|auth\/login|demo\/login)/.test(u)) issues.push(`[${who}] ${s} ${r.request().method()} ${u} on "${screen}"`);
  });
  page.on('requestfailed', (r) => { if (!/net::ERR_ABORTED/.test(r.failure()?.errorText || '')) issues.push(`[${who}] request failed ${r.url().replace(T.BASE, '')}: ${r.failure()?.errorText}`); });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/Service Worker registration blocked/.test(m.text())) issues.push(`[${who}] console.${m.type()} "${m.text().slice(0, 140)}" on "${screen}"`); });
  page.on('pageerror', (e) => issues.push(`[${who}] pageerror ${e.message} on "${screen}"`));
};
const at = (name) => { screen = name; };

async function pickPlace(page, fieldLabel, placeName) {
  await page.getByRole('button', { name: new RegExp(`Pick ${fieldLabel} from places`, 'i') }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(placeName) }).first().click();
}
const checkScreen = async (page, label) => {
  const small = await T.smallTargets(page);
  const un = await T.unlabelled(page);
  const ov = await T.hOverflow(page);
  const con = await T.contrastIssues(page);
  ok(small.length === 0, `${label}: touch targets${small.length ? ' ' + small.slice(0, 3).join('; ') : ''}`);
  ok(un.length === 0, `${label}: labels and font size${un.length ? ' ' + un.slice(0, 2).join('; ') : ''}`);
  ok(ov <= 0, `${label}: no horizontal scroll`);
  ok(con.length === 0, `${label}: contrast${con.length ? ' ' + con.slice(0, 3).join('; ') : ''}`);
};
// Is anything of the bottom nav covering the last interactive thing in the scroller? (checks the sticky bar vs the nav)
const navOverlap = (page) => page.evaluate(() => {
  const nav = document.querySelector('.bottom-nav, nav[aria-label]');
  const bar = document.querySelector('.sticky-bar');
  if (!nav || !bar) return null;
  const a = nav.getBoundingClientRect(); const b = bar.getBoundingClientRect();
  return Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
});

(async () => {
  const email = `explorer.${Date.now()}@example.test`;
  const R = await T.openPage({ ns: 'rider', light: LIGHT, extra: { permissions: ['clipboard-read', 'clipboard-write'] } });
  const rp = R.page;
  watch(rp, 'rider');
  const main = rp.locator('#main');

  step('Sign up as a fresh real rider (not a demo account)');
  at('auth');
  await rp.goto(`${T.BASE}/`);
  await rp.getByText('Ride. Hire by the hour. Hand off deliveries.').first().waitFor();
  await checkScreen(rp, 'auth');
  await shot(rp, 'x-auth');
  await rp.getByRole('button', { name: 'Sign up' }).click();
  await rp.getByRole('button', { name: /Both/ }).click();
  await rp.getByLabel('Full name').fill('Riley Explorer');
  await rp.getByLabel('Email').fill(email);
  await rp.getByLabel('Password').fill('correct horse battery');
  await checkScreen(rp, 'sign-up form');
  await shot(rp, 'x-signup');
  await rp.getByRole('button', { name: 'Create account' }).click();
  await rp.getByText('Where to, Riley?').waitFor();
  at('rider home');
  ok(await rp.locator('.demo-ribbon').count() === 1, 'the Demo ribbon is shown');
  // the nearby cars on the radar must not sit on top of each other or on the pickup pin
  await rp.getByText(/cars nearby/).waitFor();
  const crowd = await rp.evaluate(() => {
    const c = (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
    const cars = [...document.querySelectorAll('.map-svg circle[r="15"]')].map(c);
    const pin = document.querySelector('.map-svg path[d^="M0 0C-3-5"]');
    const pinHead = pin ? (() => { const r = pin.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height * 0.35 }; })() : null;
    let worst = 1e9;
    cars.forEach((a, i) => { cars.slice(i + 1).forEach((b) => { worst = Math.min(worst, Math.hypot(a.x - b.x, a.y - b.y)); }); if (pinHead) worst = Math.min(worst, Math.hypot(a.x - pinHead.x, a.y - pinHead.y)); });
    return { n: cars.length, worst: Math.round(worst) };
  });
  ok(crowd.n === 0 || crowd.worst >= 20, `nearby cars are spread apart (${crowd.n} cars, closest pair ${crowd.worst}px)`);
  await checkScreen(rp, 'rider home');
  await shot(rp, 'x-rider-home');

  step('Ride, Now: Ferry Building to Oakland, simulated driver completes it');
  at('ride form');
  await pickPlace(rp, 'pickup', 'Ferry Building');
  await pickPlace(rp, 'destination', 'Downtown Oakland');
  await rp.locator('.tier-opt').filter({ hasText: 'Standard' }).locator('.tier-price').filter({ hasText: /\$\d/ }).waitFor();
  await checkScreen(rp, 'ride form');
  await shot(rp, 'x-ride-form');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  await rp.waitForTimeout(250);
  ok([0, null].includes(await navOverlap(rp)), 'the sticky request bar does not overlap the bottom nav');
  await shot(rp, 'x-ride-form-bottom');
  await rp.getByRole('checkbox').check();
  await rp.getByRole('button', { name: /Request ride/ }).click();
  at('ride tracking: finding driver');
  await rp.getByText(/Looking for a driver/).first().waitFor();
  await checkScreen(rp, 'ride tracking (waiting)');
  await shot(rp, 'x-ride-waiting');
  await rp.getByRole('button', { name: /Demo: send a simulated driver now/ }).click();
  at('ride tracking: driver on the way');
  await rp.getByText(/Your driver/).first().waitFor();
  await shot(rp, 'x-ride-driver');
  await checkScreen(rp, 'ride tracking (driver assigned)');
  await rp.getByText('Trip complete').first().waitFor({ timeout: 120000 });
  at('ride complete');
  await shot(rp, 'x-ride-complete');
  await checkScreen(rp, 'ride complete');
  ok(!/cash\.app|venmo\.com|paypal\.me|zelle\.com/i.test(await rp.locator('body').innerText()), 'no payment handle or payment link shown');

  step('Ride, Later: a scheduled pickup');
  at('ride form (later)');
  await rp.goto(`${T.BASE}/?go=ride`);
  await rp.getByRole('heading', { name: /Where to/ }).waitFor();
  await pickPlace(rp, 'pickup', 'Union Square');
  await pickPlace(rp, 'destination', 'Oracle Park');
  await rp.getByRole('button', { name: 'Schedule for later' }).click();
  await rp.getByLabel('Pickup date and time').waitFor();
  await rp.locator('.tier-opt').filter({ hasText: 'Standard' }).locator('.tier-price').filter({ hasText: /\$\d/ }).waitFor();
  await shot(rp, 'x-ride-later-form');
  await checkScreen(rp, 'ride later form');
  await rp.getByRole('checkbox').check();
  await rp.getByRole('button', { name: /Schedule ride/ }).click();
  at('ride tracking: scheduled');
  await rp.getByText(/Scheduled/).first().waitFor();
  await shot(rp, 'x-ride-scheduled');
  await checkScreen(rp, 'scheduled ride tracking');

  step('Hire by the hour with 2 stops');
  at('hire form');
  await rp.goto(`${T.BASE}/?go=ride`);
  await rp.getByRole('heading', { name: /Where to/ }).waitFor();
  await rp.getByRole('button', { name: 'Hire by the hour' }).click();
  await pickPlace(rp, 'pickup', 'Union Square');
  await rp.getByRole('button', { name: /Add a stop/ }).click();
  await pickPlace(rp, 'Stop 1', 'Ferry Building');
  await rp.getByRole('button', { name: /Add a stop/ }).click();
  await pickPlace(rp, 'Stop 2', 'Oracle Park');
  await rp.getByRole('button', { name: 'Increase hire hours' }).click();
  await rp.getByRole('button', { name: 'Increase hire hours' }).click();
  await rp.locator('.tier-opt').filter({ hasText: 'Standard' }).locator('.tier-price').filter({ hasText: /\$\d/ }).waitFor();
  await rp.waitForTimeout(500);
  const fare = (await rp.locator('.fare-line').allInnerTexts()).join(' | ');
  ok(/stop/i.test(fare), `fare shows the stops fee (${fare.replace(/\n/g, ' ').slice(0, 120)})`);
  await shot(rp, 'x-hire-form');
  await checkScreen(rp, 'hire form');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  await rp.getByRole('checkbox').check();
  await rp.getByRole('button', { name: /Request hire/ }).click();
  at('hire tracking');
  await rp.getByText(/Looking for a driver/).first().waitFor();
  await rp.getByRole('button', { name: /Demo: send a simulated driver now/ }).click();
  await rp.getByText(/Your driver/).first().waitFor();
  await rp.waitForTimeout(800);
  await shot(rp, 'x-hire-driver');
  await checkScreen(rp, 'hire tracking (driver assigned)');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  await shot(rp, 'x-hire-driver-bottom');

  step('Relay delivery, watched to the end by the demo auto-driver');
  at('delivery form');
  await rp.goto(`${T.BASE}/?go=deliver`);
  await rp.getByLabel('Item', { exact: true }).waitFor();
  await pickPlace(rp, 'pickup address', 'Ferry Building');
  await pickPlace(rp, 'drop-off address', 'Downtown Oakland');
  await rp.getByLabel('Item', { exact: true }).fill('Box of ceramics');
  await rp.getByLabel('Recipient name').fill('Sam Lee');
  await rp.getByRole('switch', { name: /relay hand-off/i }).click();
  await rp.getByText('Relay hand-off', { exact: true }).first().waitFor();
  await shot(rp, 'x-deliver-form');
  await checkScreen(rp, 'delivery form');
  await rp.getByRole('button', { name: /Request delivery/ }).click();
  at('delivery tracking');
  await rp.getByText('Pickup PIN', { exact: true }).first().waitFor();
  await shot(rp, 'x-deliver-tracking');
  await checkScreen(rp, 'delivery tracking (new)');
  const link = await rp.getByTestId('track-link').first().innerText();
  const demoBtn = rp.getByRole('button', { name: /Demo: send a simulated driver now/ });
  await demoBtn.click();
  at('delivery tracking: auto-driver running');
  // a mid-way look: the relay hand-off shows up in the chain of custody while the demo drivers are working
  let sawLeg2 = false;
  for (let i = 0; i < 240; i += 1) {
    if (await rp.getByRole('heading', { name: 'Delivered' }).count()) break;
    if (!sawLeg2 && /Leg 2/.test(await rp.locator('body').innerText())) { sawLeg2 = true; await shot(rp, 'x-deliver-handoff'); await checkScreen(rp, 'delivery tracking (second leg)'); }
    await rp.waitForTimeout(1000);
  }
  await rp.getByRole('heading', { name: 'Delivered' }).waitFor({ timeout: 10000 });
  at('delivery complete');
  await rp.waitForTimeout(600);
  // the screen polls every few seconds, so a fast demo can skip past the mid-way look: the finished chain of custody must still show Leg 2
  ok(sawLeg2 || /Leg 2/.test(await rp.locator('body').innerText()), 'the tracking screen shows Leg 2 (the relay hand-off happened)');
  await shot(rp, 'x-deliver-complete');
  await checkScreen(rp, 'delivery complete');
  const text = await rp.locator('body').innerText();
  ok(/hand-?off|custody/i.test(text), 'the chain of custody mentions the hand-off');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  await rp.waitForTimeout(300);
  await shot(rp, 'x-deliver-complete-bottom');

  step('Public tracking link');
  at('public tracking');
  const trackUrl = (link.match(/https?:\/\/\S+/) || [])[0];
  ok(!!trackUrl, `found a tracking link (${trackUrl})`);
  if (trackUrl) {
    const pub = await T.openPage({ light: LIGHT });
    watch(pub.page, 'public');
    await pub.page.goto(trackUrl.replace(/^https?:\/\/[^/]+/, T.BASE));
    await pub.page.getByText(/Delivered|Delivery|Tracking/).first().waitFor();
    await pub.page.waitForTimeout(600);
    await shot(pub.page, 'x-public-track');
    await checkScreen(pub.page, 'public tracking');
    const t = await pub.page.locator('body').innerText();
    ok(!/PIN\s*\d{4}|Sam Lee.*\+1\d{10}/.test(t), 'public page shows no PIN digits');
    await pub.ctx.close();
  }

  step('Account and activity screens');
  at('activity');
  await rp.getByRole('button', { name: 'Trips', exact: true }).click();
  await rp.waitForTimeout(500);
  await shot(rp, 'x-activity');
  await checkScreen(rp, 'activity');
  at('payments');
  await rp.getByRole('button', { name: 'Wallet', exact: true }).click();
  await rp.waitForTimeout(500);
  await shot(rp, 'x-payments');
  await checkScreen(rp, 'payments');
  ok(!/cash\.app|venmo\.com|paypal\.me|zelle\.com/i.test(await rp.locator('body').innerText()), 'payments screen shows no handle in demo mode');
  at('account');
  await rp.getByRole('button', { name: 'Account', exact: true }).click();
  await rp.waitForTimeout(500);
  await shot(rp, 'x-account');
  await checkScreen(rp, 'account');

  step('Driver mode: add a vehicle, go online, accept a request manually, log fuel');
  // A second real rider posts a request for the driver to take (through the API).
  const other = await api('/auth/signup', { method: 'POST', body: { name: 'Pat Passenger', email: `pat.${Date.now()}@example.test`, password: 'correct horse battery', role: 'rider' } });
  ok(other.status === 201 || other.status === 200, `second rider signed up (${other.status})`);
  const q = await api('/rides', { method: 'POST', token: other.data.token, body: { kind: 'ride', mode: 'dropoff', tier: 'standard', pickup_address: 'Ferry Building', pickup_lat: 37.7955, pickup_lng: -122.3937, dropoff_address: 'Oracle Park', dropoff_lat: 37.7786, dropoff_lng: -122.3893, passengers: 1, payment_method: 'cash', consent: true } });
  ok(q.status === 201, `a request for the driver was created (${q.status})`);
  at('driver home (no vehicle)');
  await rp.goto(`${T.BASE}/`);
  await rp.getByRole('button', { name: 'Switch to driver mode' }).click();
  await rp.getByText("You're offline").first().waitFor();
  await shot(rp, 'x-driver-no-vehicle');
  await checkScreen(rp, 'driver home (no vehicle)');
  await rp.getByRole('button', { name: 'Add a vehicle' }).click();
  at('driver account / vehicles');
  await rp.getByRole('button', { name: 'Add', exact: true }).click();
  await rp.getByLabel('Make').fill('Toyota');
  await rp.getByLabel('Model').fill('Camry');
  await rp.getByLabel('Year').fill('2021');
  await rp.getByLabel('Colour').fill('Silver');
  await rp.getByLabel('Plate').fill('RBX1234');
  await shot(rp, 'x-driver-vehicle-form');
  await checkScreen(rp, 'driver vehicle form');
  await rp.getByRole('button', { name: 'Add vehicle' }).click();
  await rp.getByText(/Camry/).first().waitFor();
  await shot(rp, 'x-driver-vehicles');
  await checkScreen(rp, 'driver vehicles');
  at('driver home');
  await rp.getByRole('button', { name: 'Drive', exact: true }).click();
  await rp.getByRole('switch').first().click();
  await rp.getByText("You're online").first().waitFor();
  at('driver requests');
  await rp.getByRole('button', { name: /^Accept/ }).first().waitFor({ timeout: 20000 });
  await shot(rp, 'x-driver-requests');
  await checkScreen(rp, 'driver requests');
  await rp.getByRole('button', { name: /^Accept/ }).first().click();
  at('driver active job');
  await rp.getByText(/Go to the pickup|Head to the pickup|Arrived/i).first().waitFor({ timeout: 20000 });
  await rp.waitForTimeout(600);
  await shot(rp, 'x-driver-active');
  await checkScreen(rp, 'driver active job');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  await rp.waitForTimeout(300);
  ok([0, null].includes(await navOverlap(rp)), 'driver job: sticky bar does not overlap the bottom nav');
  await shot(rp, 'x-driver-active-bottom');
  at('driver fuel');
  await rp.getByRole('button', { name: 'Fuel', exact: true }).click();
  await rp.getByLabel('Gallons').fill('9.5');
  await rp.getByLabel('Price per gallon').fill('4.25');
  await rp.getByLabel('Station (optional)').fill('Shell Market St');
  await shot(rp, 'x-driver-fuel');
  await checkScreen(rp, 'driver fuel');
  await rp.getByRole('button', { name: 'Add fuel log' }).click();
  await rp.getByTestId('fuel-row').first().waitFor();
  ok((await rp.getByTestId('fuel-spend').innerText()).includes('40.38'), 'fuel spend shows $40.38 (9.5 x 4.25)');
  await shot(rp, 'x-driver-fuel-logged');
  at('driver earnings');
  await rp.getByRole('button', { name: 'Earnings', exact: true }).click();
  await rp.waitForTimeout(500);
  await shot(rp, 'x-driver-earnings');
  ok(!/\$-\d/.test(await rp.locator('body').innerText()), 'negative amounts read -$40.38, not $-40.38');
  await checkScreen(rp, 'driver earnings');

  step('Side-by-side demo.html');
  at('demo.html');
  const S = await T.openPage({ light: LIGHT });
  watch(S.page, 'demo');
  await S.page.goto(`${T.BASE}/demo.html`);
  await S.page.waitForTimeout(2500);
  await shot(S.page, 'x-demo-html');
  ok((await T.hOverflow(S.page)) <= 0, 'demo.html: no horizontal scroll');
  await S.ctx.close();

  step('Network and console issues over the whole pass');
  const real = issues.filter((i) => !/status of (401|403|404|409|422|429)/.test(i));
  real.forEach((i) => console.log('  -', i));
  ok(real.length === 0, `no console errors/warnings or failed requests (${real.length})`);
  await T.finish('fe3_explore');
})().catch((e) => { console.error(e); process.exit(1); });
