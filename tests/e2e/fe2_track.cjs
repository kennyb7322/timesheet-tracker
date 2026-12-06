// Public tracking page /?track=TOKEN: no login, redacted data, auto refresh, issue banner, unknown link. Usage: BASE=... VP=... node tests/e2e/fe2_track.cjs
const T = require('./lib.cjs');
const { ok, step, api, shot } = T;

const delivery = (extra = {}) => ({
  kind: 'delivery', mode: 'dropoff', tier: 'standard', pickup_address: '742 Evergreen Terrace, Springfield, CA', dropoff_address: '1313 Mockingbird Lane, Oakland, CA',
  distance_miles: 6, item_desc: 'Secret parcel', item_size: 'small', recipient_name: 'Pat Q', recipient_phone: '+14155550999', leave_with: 'recipient', payment_method: 'cash', ...extra,
});

(async () => {
  const pair = T.randomPair();
  const rider = await T.demoUser('rider', pair);
  const driver = await T.demoUser('driver', pair);

  step('A requested delivery is visible without signing in');
  const made = await api('/rides', { method: 'POST', token: rider.token, body: delivery() });
  ok(made.status === 201, 'delivery created');
  const token = made.data.share_token;
  const P = await T.openPage({});
  const pp = P.page;
  await pp.goto(`${T.BASE}/?track=${token}`);
  await pp.getByRole('heading', { name: 'Tracking your delivery' }).waitFor();
  const body0 = await pp.locator('body').innerText();
  ok(/Waiting for a driver/.test(body0), 'eta text says "Waiting for a driver"');
  ok(!/742 Evergreen|1313 Mockingbird|Secret parcel|Pat Q|\+14155550999/.test(body0), 'no exact address, item, recipient or phone');
  ok(/Springfield, CA/.test(body0) && /Oakland, CA/.test(body0), 'only the pickup and drop-off areas are shown');
  ok(await pp.locator('.demo-ribbon').count() === 1, 'the Demo ribbon is shown on the public page');
  ok(await pp.getByText('Illustrative route - not live GPS').count() > 0, 'the map is labelled illustrative');
  ok(await pp.getByText(/Exact addresses and PINs are not shown/).count() > 0, 'privacy note is shown');
  const four = await pp.locator('.milestones .milestone').evaluateAll((els) => els.map((li) => [...li.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()));
  ok(four.length === 4 && four[0] === 'Planned' && four[3] === 'Delivered', `four milestones: ${four.join(', ')}`);
  await T.a11y(pp, 'public tracking');

  step('The page refreshes by itself as the delivery moves (no reload)');
  const eta0 = (await pp.locator('.eta').innerText()).trim();
  await api(`/rides/${made.data.id}/demo/advance`, { method: 'POST', token: rider.token, body: {} });
  await pp.waitForFunction((was) => { const e = document.querySelector('.eta'); return e && e.textContent.trim() !== was; }, eta0, { timeout: 30000 });
  const eta1 = (await pp.locator('.eta').innerText()).trim();
  ok(eta1 !== eta0, `status moved on its own: "${eta0}" -> "${eta1}"`);
  ok(/Marcus|Aisha|Tom|Priya|Diego|driver/i.test(await pp.locator('body').innerText()), 'a driver first name or status is shown once assigned');
  await pp.getByText('Delivered', { exact: false }).first().waitFor({ timeout: 90000 });
  ok(true, 'the page reaches Delivered');

  step('In transit with an issue reported');
  const two = await api('/rides', { method: 'POST', token: rider.token, body: delivery({ pickup_address: '5 Elm St, Springfield, CA' }) });
  await api('/drivers/online', { method: 'POST', token: driver.token, body: { is_online: true, lat: 37.78, lng: -122.41 } });
  const acc = await api(`/rides/${two.data.id}/accept`, { method: 'POST', token: driver.token, body: {} });
  ok(acc.status === 200, 'a driver accepted');
  await api(`/rides/${two.data.id}/status`, { method: 'POST', token: driver.token, body: { status: 'arriving' } });
  const pk = await api(`/rides/${two.data.id}/pickup`, { method: 'POST', token: driver.token, body: { pin: two.data.pins.pickup } });
  ok(pk.status === 200 && pk.data.status === 'in_progress', 'pickup confirmed with the PIN');
  await pp.goto(`${T.BASE}/?track=${two.data.share_token}`);
  await pp.getByText(/In transit/).first().waitFor();
  ok(true, 'eta shows "In transit"');
  await shot(pp, 'public-track');
  await api(`/rides/${two.data.id}/exception`, { method: 'POST', token: driver.token, body: { reason: 'Recipient not available' } });
  await pp.getByText('Delivery issue reported').first().waitFor({ timeout: 30000 });
  ok(true, 'the issue banner appears after the driver reports a problem');
  ok(!/Recipient not available/.test(await pp.locator('body').innerText()), 'the driver\'s free text is not shown publicly');
  await shot(pp, 'public-track-issue');

  step('Unknown link');
  await pp.goto(`${T.BASE}/?track=0000000000000000`);
  await pp.getByText(/not found or has expired/).waitFor();
  ok(true, 'an unknown tracking link says so');

  step('Light theme and phone frame');
  const L = await T.openPage({ light: true });
  await L.page.goto(`${T.BASE}/?track=${two.data.share_token}`);
  await L.page.getByText('Delivery issue reported').first().waitFor();
  ok(await L.page.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'light', 'the saved light theme applies on the public page');
  await shot(L.page, 'public-track-light');

  await T.finish('fe2_track');
})().catch((e) => { console.error(e); process.exit(1); });
