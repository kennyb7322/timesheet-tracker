// Live-mode payment screens (demo OFF, Venmo and Zelle handles configured; the runner starts that server and passes BASE_LIVE):
// copy buttons for the handle and the note, "I paid" as a report that waits for the driver, and the driver's "I received the payment".
// Usage: BASE_LIVE=http://127.0.0.1:PORT VP=390x844 node tests/e2e/fe4_handles.cjs
process.env.BASE = process.env.BASE_LIVE || process.env.BASE;
const T = require('./lib.cjs');
const { ok, step, shot } = T;

const uniq = () => Math.random().toString(16).slice(2, 10);

async function signup(role, name) {
  const r = await T.api('/auth/signup', { method: 'POST', body: { name, email: `e2e-${uniq()}@example.test`, password: 'e2e-password-1', role } });
  if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

(async () => {
  step('Set up a finished Venmo trip through the API');
  const health = await T.api('/health');
  if (health.data.demo !== false) throw new Error('BASE_LIVE must be a server with demo off');
  const rider = await signup('rider', 'Rita Rider');
  const driver = await signup('driver', 'Dan Driver');
  await T.api('/drivers/vehicles', { method: 'POST', token: driver.token, body: { make: 'Toyota', model: 'Camry', year: 2022, color: 'Silver', plate: 'E2E123', seats: 4, tier: 'standard' } });
  await T.api('/drivers/online', { method: 'POST', token: driver.token, body: { is_online: true, lat: 37.7749, lng: -122.4194 } });
  const methods = await T.api('/payments/methods', { token: rider.token });
  const venmo = (methods.data || []).find((m) => m.method === 'venmo');
  ok(!!venmo && venmo.selectable, 'Venmo is selectable when its handle is configured and demo is off');
  const ride = await T.api('/rides', { method: 'POST', token: rider.token, body: { kind: 'ride', mode: 'dropoff', tier: 'standard', pickup_address: '1 A St, San Francisco, CA', dropoff_address: '2 B St, Oakland, CA', distance_miles: 8, passengers: 1, consent: true, payment_method: 'venmo' } });
  ok(ride.status === 201, 'ride booked');
  const rid = ride.data.id;
  await T.api(`/rides/${rid}/accept`, { method: 'POST', token: driver.token });
  await T.api(`/rides/${rid}/status`, { method: 'POST', token: driver.token, body: { status: 'arriving' } });
  await T.api(`/rides/${rid}/status`, { method: 'POST', token: driver.token, body: { status: 'in_progress' } });
  await T.sleep(31000);   // the server's 30 second minimum for a trip
  const done = await T.api(`/rides/${rid}/status`, { method: 'POST', token: driver.token, body: { status: 'completed' } });
  ok(done.status === 200 && done.data.status === 'completed', 'driver completed the trip');

  step('Rider: copy buttons, then "I paid" is only a report');
  const R = await T.openPage({ ns: 'rider', token: rider.token, extra: { permissions: ['clipboard-read', 'clipboard-write'] } });
  const rp = R.page;
  await rp.goto(`${T.BASE}/?as=rider`);
  await rp.getByRole('button', { name: 'Trips' }).click();
  await rp.getByRole('button', { name: /^History/ }).click();
  await rp.getByRole('button', { name: new RegExp(`Open trip ${rid}, completed`) }).click();
  await rp.getByTestId('completion-card').waitFor();
  await rp.getByRole('button', { name: /^Pay \$/ }).click();
  await rp.getByRole('dialog').getByRole('button', { name: /^Pay \$/ }).click();
  const dlg = rp.getByRole('dialog');
  await dlg.locator('.pay-handle').filter({ hasText: 'rb-venmo' }).waitFor();
  ok(true, 'the Venmo handle is shown');
  const fs = await dlg.locator('.pay-handle').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  ok(fs >= 18, `the handle is at least 18 px (${fs.toFixed(1)})`);
  ok(await dlg.locator('.pay-handle').evaluate((el) => getComputedStyle(el).userSelect !== 'none'), 'the handle can be selected');
  await dlg.getByRole('button', { name: 'Copy handle' }).click();
  ok((await rp.evaluate(() => navigator.clipboard.readText())) === 'rb-venmo', 'Copy handle puts the handle on the clipboard');
  await dlg.getByRole('button', { name: 'Copy note' }).click();
  ok((await rp.evaluate(() => navigator.clipboard.readText())) === `RideshareB #${rid}`, 'Copy note puts the payment note on the clipboard');
  ok(await dlg.getByRole('link', { name: /Open Venmo/ }).count() === 1, 'there is an Open Venmo link');
  await T.a11y(rp, 'handle payment sheet');
  await shot(rp, 'review-pay-handle');
  await dlg.getByRole('button', { name: 'I paid' }).click();
  await dlg.getByText('Thanks, we told your driver').waitFor();
  ok(true, 'I paid shows that the driver still has to confirm');
  await dlg.getByRole('button', { name: 'Done' }).click();
  const card = rp.getByTestId('completion-card');
  await card.getByText(/waiting for your driver to confirm/i).waitFor();
  ok(await card.getByRole('button', { name: /^Pay \$/ }).count() === 0, 'the card no longer offers to pay again');
  const live = await T.api(`/rides/${rid}`, { token: rider.token });
  ok(live.data.payment_status === 'pending' && live.data.payment_reference === 'reported', 'the server keeps the trip unpaid (reported)');
  await R.ctx.close();

  step('Driver: confirm receipt');
  const D = await T.openPage({ ns: 'driver', token: driver.token });
  const dp = D.page;
  await dp.goto(`${T.BASE}/?as=driver`);
  await dp.getByRole('button', { name: 'Earnings' }).click();
  await dp.getByText('Rider says they paid - confirm when it arrives').waitFor();
  const before = await T.api('/drivers/earnings', { token: driver.token });
  ok(before.data.paid_trips === 0 && before.data.unpaid_gross > 0, 'the reported payment is not yet earnings (awaiting payment)');
  await T.a11y(dp, 'driver earnings with a payment to confirm');
  await dp.getByRole('button', { name: 'I received the payment' }).click();
  await dp.getByText('Confirmed by you').waitFor();
  ok(await dp.getByRole('button', { name: 'I received the payment' }).count() === 0, 'the confirm button goes away');
  const after = await T.api('/drivers/earnings', { token: driver.token });
  ok(after.data.paid_trips === 1 && after.data.gross > 0, 'once confirmed the trip counts as paid earnings');
  await shot(dp, 'review-driver-confirm');
  await D.ctx.close();

  await T.finish('fe4_handles');
})().catch((e) => { console.error(e); process.exit(1); });
