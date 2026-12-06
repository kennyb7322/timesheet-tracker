// Rider booking: ride (Ferry Building to SFO), freight by the hour, a scheduled delivery, deep links ?go=ride|deliver|freight and the
// accessibility basics of each form. Usage: BASE=http://127.0.0.1:PORT VP=390x844 node tests/e2e/fe2_rider.cjs
const T = require('./lib.cjs');
const { ok, step, shot } = T;

async function pickPlace(page, fieldLabel, placeName) {
  await page.getByRole('button', { name: new RegExp(`Pick ${fieldLabel} from places`, 'i') }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(placeName) }).first().click();
}

(async () => {
  const pair = T.randomPair();
  const rider = await T.demoUser('rider', pair);
  const R = await T.openPage({ ns: 'rider', token: rider.token });
  const rp = R.page;
  const main = rp.locator('#main');

  step('Deep link ?go=ride: book Ferry Building to SFO');
  await rp.goto(`${T.BASE}/?as=rider&go=ride`);
  await rp.getByRole('heading', { name: /Where to/ }).waitFor();
  ok(await rp.getByRole('button', { name: 'Ride', exact: true }).first().getAttribute('aria-pressed') === 'true', 'Ride segment is selected');
  ok(await rp.locator('.demo-ribbon').count() === 1, 'the Demo ribbon is shown');
  await pickPlace(rp, 'pickup', 'Ferry Building');
  await pickPlace(rp, 'destination', 'SFO Airport');
  await rp.locator('.tier-opt').filter({ hasText: 'Standard' }).locator('.tier-price').filter({ hasText: '$38.49' }).waitFor();
  ok(true, 'Standard shows the SPEC vector fare $38.49 (15.1 mi by coordinates)');
  await T.a11y(rp, 'ride form');
  await shot(rp, 'rider-ride-form');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  const btn = rp.getByRole('button', { name: /Request ride/ });
  ok(await btn.isDisabled(), 'Request is disabled until the consent line is ticked');
  await rp.getByRole('checkbox').check();
  await btn.click();
  await rp.getByText(/Looking for a driver/).first().waitFor();
  await rp.getByRole('button', { name: /Demo: send a simulated driver now/ }).click();
  await rp.getByText(/Your driver|Trip complete|Driver/).first().waitFor();
  await rp.getByText('Trip complete').first().waitFor({ timeout: 90000 });
  ok(true, 'the simulated driver finished the ride');
  ok(!/\$UCSRides|cash\.app|venmo\.com|paypal\.me/i.test(await rp.locator('body').innerText()), 'no payment handle or deeplink is shown in demo mode');

  step('Deep link ?go=freight: hourly cargo van, no passengers');
  await rp.goto(`${T.BASE}/?as=rider&go=freight`);
  await rp.getByLabel('What is being moved? (optional)').waitFor();
  ok(await rp.getByRole('button', { name: 'Freight', exact: true }).getAttribute('aria-pressed') === 'true', 'Freight segment is selected');
  ok(await rp.getByText(/carry no passengers/i).count() > 0, 'the form says freight carries no passengers');
  ok(await rp.getByText('Passengers', { exact: true }).count() === 0, 'there is no passenger stepper');
  await rp.getByRole('button', { name: 'Hire by the hour' }).click();
  await pickPlace(rp, 'pickup address', 'Union Square');
  await rp.getByLabel('What is being moved? (optional)').fill('Sofa and two boxes');
  await rp.getByRole('button', { name: /Half a van/ }).click();
  await rp.getByRole('button', { name: /Driver helps load/ }).click();
  await rp.getByText('Maximum total').waitFor();
  const q = await T.api('/rides/quote', { method: 'POST', body: { kind: 'freight', mode: 'hourly', tier: 'cargo', duration_hours: 2 } });
  const want = `$${q.data.total.toFixed(2)}`;
  ok(q.data.total === 137.5, `server quote for 2 h cargo van is ${want}`);
  await rp.locator('.sticky-bar .bar-total').filter({ hasText: want }).waitFor();
  ok(true, 'the fare bar shows the maximum for the booked hours');
  await T.a11y(rp, 'freight form');
  await shot(rp, 'freight-form');
  await rp.getByRole('button', { name: /Request hire/ }).click();
  await rp.getByText(/Looking for a driver/).first().waitFor();
  ok(await rp.getByText('Freight', { exact: true }).first().isVisible(), 'tracking shows the Freight badge');
  ok(await rp.getByText('Pickup PIN', { exact: true }).count() === 0, 'freight has no PIN cards');
  ok(await rp.getByTestId('track-link').count() === 1, 'freight has a tracking link');
  await shot(rp, 'freight-tracking');

  step('Scheduled delivery with validation hints');
  await rp.goto(`${T.BASE}/?as=rider&go=deliver`);
  await rp.getByLabel('Item', { exact: true }).waitFor();
  // The previous freight request is still open, so the form is below it: open trips list is on top.
  const reqBtn = rp.getByRole('button', { name: /Request delivery/ });
  ok(await reqBtn.isDisabled(), 'Request delivery starts disabled');
  ok(/Add a pickup address/.test(await rp.locator('.bar-hint').innerText()), 'the sticky bar says what is missing');
  await pickPlace(rp, 'pickup address', 'Union Square');
  await pickPlace(rp, 'drop-off address', 'Oracle Park');
  await rp.getByLabel('Item', { exact: true }).fill('Laptop in a padded bag');
  await rp.getByLabel('Recipient name').fill('Alex');
  await rp.getByRole('button', { name: 'Schedule for later' }).click();
  await rp.getByLabel('Pickup date and time').waitFor();
  const label = await rp.getByRole('button', { name: /Schedule delivery/ }).count();
  ok(label === 1, 'the button reads "Schedule delivery" for a later pickup');
  await rp.getByRole('button', { name: /Cargo van/ }).click();
  await rp.getByRole('button', { name: /Schedule delivery/ }).click();
  await rp.getByText('Pickup PIN', { exact: true }).first().waitFor();
  ok(await rp.getByText(/Scheduled/).count() > 0, 'tracking shows the Scheduled badge');
  ok(await rp.getByText('Cargo van').count() > 0, 'the cargo van tier was kept');
  await T.a11y(rp, 'delivery tracking');

  await T.finish('fe2_rider');
})().catch((e) => { console.error(e); process.exit(1); });
