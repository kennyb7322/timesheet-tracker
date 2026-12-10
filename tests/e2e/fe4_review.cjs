// Review round regression checks (PHP server, demo mode): "Demo as driver", the rating sheet, sheet focus, the first screen of the
// booking form, the consent hint, the tracking link on rides, the trip-complete card, the Back button, a cold start without network,
// short viewports, copy buttons for handle payments, and the privacy links.
// Usage: BASE=http://127.0.0.1:PORT VP=390x844 node tests/e2e/fe4_review.cjs
const T = require('./lib.cjs');
const { ok, step, shot } = T;

async function pickPlace(page, fieldLabel, placeName) {
  await page.getByRole('button', { name: new RegExp(`Pick ${fieldLabel} from places`, 'i') }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(placeName) }).first().click();
}

const box = (loc) => loc.boundingBox();

(async () => {
  // ---------------------------------------------------------------- Demo as driver opens driver mode
  step('Demo as driver lands in driver mode');
  {
    const { page } = await T.openPage({ ns: '' });
    await page.goto(`${T.BASE}/`);
    await page.getByRole('button', { name: 'Demo as driver' }).click();
    await page.getByText("You're offline").first().waitFor();
    ok(await page.getByText('Go online to see requests').count() > 0, '"Demo as driver" shows the driver card (offline, go online), not the rider booking page');
    ok(await page.getByRole('heading', { name: /Where to/ }).count() === 0, 'the rider booking heading is not shown');
    // signing out and using "Demo as rider" gives the booking page again, reusing nothing of the driver session
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('button', { name: /Sign out/ }).click();
    await page.getByRole('button', { name: 'Demo as rider' }).click();
    await page.getByRole('heading', { name: /Where to/ }).waitFor();
    ok(true, '"Demo as rider" opens the booking page');
    // a second "Demo as driver" reuses the saved demo session instead of minting another account
    const before = await page.evaluate(() => localStorage.getItem('rb_demo_session.driver'));
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('button', { name: /Sign out/ }).click();
    await page.getByRole('button', { name: 'Demo as driver' }).click();
    await page.getByText("You're offline").first().waitFor();
    const after = await page.evaluate(() => localStorage.getItem('rb_demo_session.driver'));
    ok(!!before && before === after, 'a still-valid demo session is reused (the demo pool is shared)');
  }

  // ---------------------------------------------------------------- booking form first screen, consent hint, tracking link
  step('Booking form: first screen and consent hint');
  const pair = T.randomPair();
  const rider = await T.demoUser('rider', pair);
  const R = await T.openPage({ ns: 'rider', token: rider.token });
  const rp = R.page;
  await rp.goto(`${T.BASE}/?as=rider&go=ride`);
  await rp.getByRole('heading', { name: /Where to/ }).waitFor();
  const main = await box(rp.locator('#main'));
  const nav = await box(rp.locator('.bottom-nav'));
  const bar = await box(rp.locator('.sticky-bar'));
  const pickupBox = await box(rp.getByLabel('Pickup', { exact: true }));
  ok(pickupBox && pickupBox.y > main.y && pickupBox.y + pickupBox.height < (bar ? bar.y : nav.y), `the Pickup input is on the first screen above the Request bar (y ${Math.round(pickupBox?.y)}, bar ${Math.round(bar?.y)})`);
  const mapBox = await box(rp.locator('.map').first());
  ok(mapBox && mapBox.y > pickupBox.y, 'the map sits below Where and When');
  ok(mapBox && mapBox.height <= 190, `the map is compact (${Math.round(mapBox?.height)} px)`);
  const formHeight = await rp.locator('#main').evaluate((el) => el.scrollHeight);
  ok(formHeight < 3600, `the whole form is shorter than before (${formHeight} px, was about 4700)`);
  ok(await rp.getByRole('group', { name: /Ride preferences/ }).count() === 0, 'preferences start collapsed');
  const sums = await rp.locator('details.collapse > summary').allInnerTexts();
  ok(sums.length >= 4 && sums.some((t) => /payment method/i.test(t)) && sums.some((t) => /cash/i.test(t)), `collapsed sections show a summary line (${sums.map((t) => t.replace(/\s+/g, ' ')).join(' | ')})`);
  await T.a11y(rp, 'booking first screen');
  await shot(rp, 'review-booking-first-screen');

  await pickPlace(rp, 'pickup', 'Ferry Building');
  await pickPlace(rp, 'destination', 'SFO Airport');
  await rp.locator('.tier-opt').filter({ hasText: 'Standard' }).locator('.tier-price').filter({ hasText: '$' }).waitFor();
  const hint = rp.locator('.bar-hint');
  ok(/consent/i.test(await hint.innerText()), 'the hint under the Request button names the missing consent');
  const hintBox = await box(hint);
  ok(hintBox.height >= 40, `the hint is a tap target (${Math.round(hintBox.height)} px high)`);
  await hint.click();
  await rp.waitForFunction(() => document.activeElement && document.activeElement.type === 'checkbox');
  await rp.waitForTimeout(900);
  const cb = await box(rp.locator('#bk-consent input'));
  ok(cb.y > main.y && cb.y < nav.y, 'tapping the hint scrolls to the consent checkbox and focuses it');
  const dist = Math.abs(cb.y - (await box(rp.getByRole('button', { name: /Request ride/ })).then((b) => b.y)));
  ok(dist < 400, `the consent line sits next to the Request bar (${Math.round(dist)} px away)`);
  await rp.getByRole('checkbox').check();
  ok(await rp.getByRole('button', { name: /Request ride/ }).isEnabled(), 'Request is enabled once consent is given');
  // pay by a (simulated) app so that the trip ends with a payment to make
  await rp.locator('details.collapse > summary').filter({ hasText: /payment method/i }).click();
  await rp.getByRole('button', { name: /Venmo/ }).first().click();

  step('Sheets do not open the keyboard');
  await rp.getByRole('button', { name: /Pick pickup from places/i }).click();
  await rp.getByRole('dialog').waitFor();
  const tag = await rp.evaluate(() => `${document.activeElement.tagName}:${document.activeElement.getAttribute('role') || ''}`);
  ok(tag === 'DIV:dialog', `focus lands on the dialog itself (${tag}), not on a text field`);
  await rp.keyboard.press('Escape');
  await rp.getByRole('dialog').waitFor({ state: 'detached' });

  step('Back button closes a sheet and never leaves the app');
  await rp.getByRole('button', { name: /Pick pickup from places/i }).click();
  await rp.getByRole('dialog').waitFor();
  await rp.goBack();
  await rp.getByRole('dialog').waitFor({ state: 'detached' });
  ok(rp.url().startsWith(T.BASE), 'Back closed the sheet and the app is still open');
  await rp.getByRole('button', { name: 'Account' }).click();
  await rp.getByText('Privacy', { exact: true }).first().waitFor();
  const priv = rp.getByRole('link', { name: /privacy notice/i });
  ok(await priv.count() > 0 && /\/privacy\.html$/.test(await priv.first().getAttribute('href')), 'the Account page links to the privacy notice');
  await rp.goBack();
  await rp.getByRole('heading', { name: /Where to/ }).waitFor();
  ok(true, 'Back from the Account tab returns to the Ride tab');
  ok(rp.url().startsWith(T.BASE), 'the app is still open after Back');

  step('Ride tracking link, completion card and payment');
  await rp.getByRole('button', { name: /Request ride/ }).click();
  await rp.getByText(/Looking for a driver/).first().waitFor();
  await rp.getByRole('button', { name: /Demo: send a simulated driver now/ }).click();
  await rp.getByText('Share your trip').first().waitFor({ timeout: 30000 });
  const link = await rp.getByTestId('track-link').innerText();
  ok(/\/\?track=[0-9a-f]{16}$/.test(link), `a live ride shows its tracking link (${link.slice(-24)})`);
  ok(await rp.getByRole('button', { name: /Copy link/ }).count() === 1 && await rp.getByRole('button', { name: /Share/ }).count() >= 1, 'copy and share controls are present');
  await rp.getByText('Trip complete').first().waitFor({ timeout: 90000 });
  const card = await box(rp.getByTestId('completion-card'));
  const vh = T.VIEWPORT.height;
  ok(card && card.y < vh - 120, `the trip-complete card (rate, pay) starts on the first screen (y ${Math.round(card?.y)} of ${vh})`);
  const payBtn = rp.getByRole('button', { name: /^Pay \$/ });
  ok(await payBtn.isEnabled(), 'Pay is enabled without rating first');
  await rp.getByRole('button', { name: 'Rate', exact: true }).click();
  const rate = rp.getByRole('dialog');
  await rate.waitFor();
  const stars = await rate.getByRole('radio').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  ok(stars.length === 5 && new Set(stars).size === 1, `the five stars sit on one row (${stars.join(',')})`);
  await rp.waitForTimeout(600);   // the sheet slides up
  const submit = await box(rate.getByRole('button', { name: 'Submit' }));
  ok(submit.y + submit.height <= T.VIEWPORT.height, `Submit is on screen without scrolling (bottom ${Math.round(submit.y + submit.height)} of ${T.VIEWPORT.height})`);
  const focused = await rp.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('role') || document.activeElement.tagName);
  ok(focused !== 'tip-custom', `the tip field is not focused when the rating sheet opens (${focused})`);
  ok(await rate.getByText(/5 of 5 stars/).count() === 1, 'the chosen rating is also written out');
  await rate.getByRole('radio', { name: '3 stars' }).click();
  ok(await rate.getByText(/3 of 5 stars/).count() === 1, 'the written rating follows the stars');
  await rate.getByRole('button', { name: 'Submit' }).click();
  await rp.getByRole('dialog').waitFor({ state: 'detached' });
  await shot(rp, 'review-trip-complete');
  await R.ctx.close();

  // ---------------------------------------------------------------- cold start without network
  step('Cold start offline shows the saved session, not a sign-in form');
  {
    const { page } = await T.openPage({});
    // the un-namespaced token key
    await page.addInitScript((t) => { try { localStorage.setItem('rb_token', t); } catch { /* ignore */ } }, rider.token);
    await page.route('**/api/**', (route) => route.abort('internetdisconnected'));
    await page.goto(`${T.BASE}/`);
    await page.getByText("You're offline").first().waitFor();
    ok(await page.getByRole('button', { name: 'Try again' }).count() === 1, 'a single "Try again" button');
    ok(await page.getByLabel('Password').count() === 0 && await page.getByRole('button', { name: 'Log in' }).count() === 0, 'no credential form is shown');
    ok(/session is saved/i.test(await page.locator('body').innerText()), 'the screen says the session is saved');
    await shot(page, 'review-offline-cold-start');
    await page.unroute('**/api/**');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('heading', { name: /Where to/ }).waitFor();
    ok(true, 'Try again restores the signed-in app once the network is back');
    await page.context().close();
  }

  // ---------------------------------------------------------------- short viewports
  step('Short viewports keep the form usable');
  for (const vp of [{ width: 740, height: 360 }, { width: 360, height: 470 }]) {
    const { page, ctx } = await T.openPage({ ns: 'rider', token: rider.token, viewport: vp });
    await page.goto(`${T.BASE}/?as=rider&go=ride`);
    await page.getByRole('heading', { name: /Where to/ }).waitFor();
    const m = await page.evaluate(() => {
      const main = document.getElementById('main').getBoundingClientRect();
      return { main: Math.round(main.height), bar: getComputedStyle(document.querySelector('.sticky-bar')).position, frame: Math.round(document.querySelector('.frame').getBoundingClientRect().height) };
    });
    ok(m.main >= 190, `${vp.width}x${vp.height}: the scrolling area is ${m.main} px (was about 177)`);
    ok(m.bar === 'static', `${vp.width}x${vp.height}: the Request bar scrolls with the form instead of covering it`);
    if (vp.width >= 600) ok(m.frame >= vp.height - 2, `${vp.width}x${vp.height}: the frame uses the whole height (${m.frame})`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- public tracking page footer
  step('Public tracking page links to the privacy notice');
  {
    const p2 = T.randomPair();
    const r2 = await T.demoUser('rider', p2);
    const ride = await T.api('/rides', { method: 'POST', token: r2.token, body: { kind: 'ride', mode: 'dropoff', tier: 'standard', pickup_address: '1 A St, San Francisco, CA', dropoff_address: '2 B St, Oakland, CA', distance_miles: 8, passengers: 1, consent: true, payment_method: 'cash' } });
    const { page } = await T.openPage({});
    await page.goto(`${T.BASE}/?track=${ride.data.share_token}`);
    await page.getByRole('heading').first().waitFor();
    const l = page.getByRole('link', { name: 'Privacy' });
    ok(await l.count() === 1 && /\/privacy\.html$/.test(await l.getAttribute('href')), 'the tracking page footer links to /privacy.html');
    await page.context().close();
    const auth = await T.openPage({});
    await auth.page.goto(`${T.BASE}/`);
    await auth.page.getByRole('button', { name: 'Log in' }).first().waitFor();
    ok(await auth.page.getByRole('link', { name: /privacy notice/i }).count() === 1, 'the sign-in screen links to the privacy notice');
    await auth.ctx.close();
  }

  await T.finish('fe4_review');
})().catch((e) => { console.error(e); process.exit(1); });
