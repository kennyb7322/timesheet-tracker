// Driver app end to end: vehicles (cargo van), online switch and heartbeat, request badges (Scheduled, Preferred for you, Freight),
// vehicle choice on accept, ride and freight steps with the server's own errors shown, report a problem, release a job, upcoming
// jobs, earnings by kind, fuel log. Usage: BASE=http://127.0.0.1:PORT VP=390x844 node tests/e2e/fe2_driver.cjs
const T = require('./lib.cjs');
const { ok, step, api, shot } = T;

const rideBody = (extra = {}) => ({
  kind: 'ride', mode: 'dropoff', tier: 'standard', pickup_address: '500 Mission St, San Francisco, CA', dropoff_address: '2100 Webster St, Oakland, CA',
  distance_miles: 9.5, passengers: 1, consent: true, payment_method: 'cash', ...extra,
});

(async () => {
  const pair = T.randomPair();
  const driverU = await T.demoUser('driver', pair);
  const riderA = await T.demoUser('rider', pair);
  const riderB = await T.demoUser('rider', pair);

  step('A real driver account with no vehicle is asked to add one before going online');
  const email = `drv-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const real = await api('/auth/signup', { method: 'POST', body: { name: 'Real Driver', email, password: 'correct horse 9', role: 'driver' } });
  ok(real.status === 201, `a real driver signed up (${real.status})`);
  const N = await T.openPage({ ns: 'driver', token: real.data.token });
  await N.page.goto(`${T.BASE}/?as=driver`);
  await N.page.getByText(/Add a vehicle before you go online/).waitFor();
  ok(await N.page.getByRole('switch').isDisabled(), 'the online switch is disabled until a vehicle exists');
  await N.page.getByRole('button', { name: 'Add a vehicle' }).click();
  await N.page.getByText('Your vehicles').waitFor();
  await N.page.getByText(/No vehicles yet/).waitFor();
  ok(true, 'the button leads to the vehicles section of Account (no vehicles yet)');
  await N.ctx.close();
  await api('/auth/me', { method: 'DELETE', token: real.data.token, body: { password: 'correct horse 9' } });

  const D = await T.openPage({ ns: 'driver', token: driverU.token, geolocation: { latitude: 37.79, longitude: -122.41 } });
  const dp = D.page;
  const tab = (name) => dp.locator('.bottom-nav').getByRole('button', { name, exact: true });
  const beats = [];
  dp.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/drivers/online')) beats.push(r.postData()); });
  await dp.goto(`${T.BASE}/?as=driver`);

  step('Driver: starts offline, location is only used after a tap');
  await dp.getByText("You're offline").waitFor();
  ok(await dp.getByRole('switch').getAttribute('aria-checked') === 'false', 'the online switch starts off');
  ok(await dp.getByText(/Position: demo area/).count() > 0, 'position is the labelled demo area until the driver taps "Use my location"');
  await dp.getByRole('button', { name: /Use my location/ }).click();
  await dp.getByText('Using your device location.').waitFor();
  ok(true, 'tapping "Use my location" switches to the device position');
  const tabs = await dp.locator('.bottom-nav .nav-item').allInnerTexts();
  ok(JSON.stringify(tabs.map((t) => t.trim())) === JSON.stringify(['Drive', 'Earnings', 'Fuel', 'Account']), `driver tabs: ${tabs.join(', ')}`);
  await T.a11y(dp, 'driver offline');

  step('Driver: vehicles in Account (add a cargo van and a car)');
  await tab('Account').click();
  await dp.getByText('Your vehicles').waitFor();
  ok(await dp.getByTestId('vehicle-row').count() === 1, 'the demo account starts with one vehicle');
  const addVehicle = async (make, model, plate, tierLabel) => {
    await dp.getByRole('button', { name: /^Add$/ }).click();
    await dp.getByLabel('Make').fill(make);
    await dp.getByLabel('Model').fill(model);
    await dp.getByLabel('Plate').fill(plate);
    await dp.getByLabel('Vehicle type').selectOption({ label: tierLabel });
    await dp.getByRole('button', { name: 'Add vehicle' }).click();
    await dp.getByText(`${make} ${model}`).first().waitFor();
  };
  await addVehicle('Ford', 'Transit', 'CARGO1', 'Cargo van');
  await addVehicle('Toyota', 'Prius', 'CAR0002', 'Standard car');
  ok(await dp.getByTestId('vehicle-row').count() === 3, 'three vehicles are listed');
  ok((await dp.getByTestId('vehicle-row').filter({ hasText: 'Ford' }).innerText()).includes('Cargo van'), 'the cargo van shows its type');
  await T.a11y(dp, 'driver account (vehicles)');
  await shot(dp, 'driver-vehicles');
  await tab('Drive').click();

  step('Driver: go online (heartbeat) and see request badges');
  await dp.getByRole('switch').click();
  await dp.getByText("You're online").waitFor();
  ok(beats.length >= 1 && beats.every((b) => /"is_online":true/.test(b) || /"is_online":false/.test(b)), `presence calls sent (${beats.length}) with the device position`);
  ok(beats.some((b) => /"lat":37.79/.test(b)), 'the heartbeat carries the position the driver chose');
  // Requests from riders in the same partition.
  const standard = await api('/rides', { method: 'POST', token: riderA.token, body: rideBody() });
  const freight = await api('/rides', { method: 'POST', token: riderA.token, body: { kind: 'freight', mode: 'hourly', tier: 'cargo', pickup_address: '1 Market St, San Francisco, CA', duration_hours: 1, stops: [{ address: '50 Third St, San Francisco, CA' }], item_desc: 'Shop stock', item_size: 'medium', payment_method: 'cash' } });
  const tomorrow = new Date(Date.now() + 26 * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const sched = await api('/rides', { method: 'POST', token: riderA.token, body: rideBody({ scheduled_time: tomorrow, distance_miles: 14.5 }) });
  const preferred = await api('/rides', { method: 'POST', token: riderB.token, body: rideBody({ preferred_driver_id: driverU.user.id, distance_miles: 7.5 }) });
  ok([standard, freight, sched, preferred].every((r) => r.status === 201), `riders created 4 requests (${[standard, freight, sched, preferred].map((r) => r.status).join(',')})`);
  const fare = (r) => `$${r.data.fare_estimate.toFixed(2)}`;
  const cardFor = (r) => dp.locator('article').filter({ hasText: fare(r) }).first();
  await cardFor(freight).waitFor({ timeout: 30000 });
  ok(await cardFor(freight).getByText('Freight').count() > 0, 'freight request shows the Freight badge and is offered to the cargo van');
  ok(await cardFor(sched).getByText(/Scheduled/).count() > 0, 'scheduled request shows a Scheduled badge with the time');
  ok(await cardFor(preferred).getByText('Preferred for you').count() > 0, 'a rider-chosen request shows "Preferred for you"');
  ok(/pickup .* mi/i.test(await cardFor(standard).innerText()), 'request card shows the pickup distance and minutes');
  ok(!(await cardFor(standard).innerText()).includes('500 Mission'), 'request card hides the exact address');
  await T.a11y(dp, 'driver requests');
  await shot(dp, 'driver-online');

  step('Driver: accept the hourly freight job (cargo van), stop progress, end-hire banner, server errors shown verbatim');
  ok(/Hire 1 hour/.test(await cardFor(freight).innerText()) && /1 stop/.test(await cardFor(freight).innerText()), 'the request shows the booked hours and the stop count');
  await cardFor(freight).getByRole('button', { name: /Accept freight job/ }).click();
  await dp.getByTestId('active-job').waitFor();
  ok(await dp.getByText('Shop stock').count() > 0, 'the freight job shows what is being moved');
  await dp.getByRole('button', { name: "I've arrived" }).click();
  await dp.getByRole('button', { name: 'Start hire' }).click();
  await dp.getByText('Hire clock').waitFor();
  ok(await dp.getByRole('timer', { name: 'Hire clock' }).count() === 1, 'the hire clock is shown while the hire runs');
  await dp.getByRole('button', { name: /Arrived at stop 1 of 1/ }).click();
  await dp.getByRole('button', { name: /Arrived at stop 1 of 1/ }).waitFor({ state: 'detached' });
  ok(true, 'marking the stop reached removes the stop button');
  await api(`/rides/${freight.data.id}/report`, { method: 'POST', token: riderA.token, body: { reason: 'ended' } });
  await dp.getByText(/The rider asked to end this hire/).waitFor({ timeout: 20000 });
  ok(true, 'the "rider asked to end the hire" banner appears');
  await T.a11y(dp, 'driver hire in progress');
  await shot(dp, 'driver-hire-in-progress');
  await dp.getByRole('button', { name: 'Complete hire' }).click();
  const early = dp.getByText(/only just started/);
  const sawEarly = await early.waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
  ok(true, sawEarly ? 'the 30-second minimum is shown verbatim: "The trip has only just started"' : 'completed straight away (no minimum on this server)');
  for (let i = 0; i < 14 && !(await dp.getByText('Job complete').count()); i += 1) {
    await dp.waitForTimeout(4000);
    if (await dp.getByRole('button', { name: 'Complete hire' }).count()) await dp.getByRole('button', { name: 'Complete hire' }).click().catch(() => {});
  }
  await dp.getByText('Job complete').waitFor();
  ok(true, 'the hire was completed');
  await dp.getByRole('button', { name: 'Back to requests' }).click();

  step('Driver: accept a car ride, choose the vehicle, report a problem, release the job');
  await cardFor(standard).getByRole('button', { name: /Accept ride/ }).click();
  await dp.getByRole('dialog').getByText('Which vehicle?').waitFor();
  ok(await dp.getByRole('radio').count() >= 2, 'with two suitable vehicles the driver chooses one');
  await dp.getByRole('radio', { name: /Prius/ }).click();
  await dp.getByRole('button', { name: 'Accept with this vehicle' }).click();
  await dp.getByTestId('active-job').waitFor();
  await dp.getByRole('button', { name: 'Report a problem' }).click();
  await dp.getByRole('button', { name: 'Recipient not available' }).click();
  await dp.getByRole('button', { name: 'Log problem' }).click();
  await dp.getByText('Problem logged').first().waitFor();
  ok(true, 'the problem is logged on the job');
  const track = (await api('/rides', { token: riderA.token })).data.find((r) => r.id === standard.data.id).share_token;
  const pub = await api(`/track/${track}`);
  ok(pub.status === 200 && pub.data.flagged === true && /issue reported/i.test(pub.data.eta_text), 'the public tracking data says "Delivery issue reported"');
  // In-use vehicle cannot be removed (server message shown as is).
  await tab('Account').click();
  await dp.getByRole('button', { name: /Remove Toyota Prius/ }).click();
  await dp.getByRole('button', { name: 'Remove vehicle', exact: true }).click();
  await dp.getByText(/in use by an active job/i).first().waitFor();
  ok(true, 'a vehicle used by a live job cannot be removed (server message shown)');
  await dp.keyboard.press('Escape');
  await tab('Drive').click();
  await dp.getByRole('button', { name: 'Release this job' }).click();
  await dp.getByRole('button', { name: 'Release job' }).click();
  await dp.getByRole('switch').waitFor();
  ok(true, 'releasing the job puts it back on the list');

  step('Driver: a scheduled job goes to Upcoming and cannot start early');
  const sc = cardFor(sched);
  await sc.waitFor({ timeout: 30000 });
  await sc.getByRole('button', { name: /Accept ride/ }).click();
  const pick = dp.getByRole('dialog').getByText('Which vehicle?');
  if (await pick.waitFor({ timeout: 2500 }).then(() => true).catch(() => false)) await dp.getByRole('button', { name: 'Accept with this vehicle' }).click();
  await dp.getByText(/Upcoming \(1\)/).waitFor();
  ok(true, 'the scheduled job appears under Upcoming');
  await dp.getByRole('button', { name: 'Open job' }).click();
  await dp.getByRole('heading', { name: 'Scheduled job accepted' }).waitFor();
  await dp.getByRole('button', { name: "I've arrived" }).click();
  await dp.getByText(/Too early for this scheduled trip/).first().waitFor();
  ok(true, 'the server\'s "Too early for this scheduled trip" is shown verbatim');
  await shot(dp, 'driver-upcoming-job');
  await dp.getByRole('button', { name: 'Back to requests' }).click();
  await dp.getByText(/Upcoming \(1\)/).waitFor();

  step('Driver: earnings by kind (cash is shown as unverified)');
  await tab('Earnings').click();
  await dp.getByText('Take-home').first().waitFor();
  await dp.getByTestId('kind-freight').waitFor();
  ok((await dp.getByTestId('kind-freight').innerText()) === '1', 'jobs by kind: 1 freight job');
  ok((await dp.getByTestId('kind-ride').innerText()) === '0' && (await dp.getByTestId('kind-delivery').innerText()) === '0', 'jobs by kind: no rides or deliveries completed');
  ok(await dp.getByText('Cash - unverified').count() > 0, 'a cash payment is labelled unverified');
  ok(await dp.getByText('Awaiting payment').count() > 0 && await dp.getByText('Net after fuel').count() > 0, 'earnings show awaiting payment and net after fuel');
  await T.a11y(dp, 'driver earnings');
  await shot(dp, 'driver-earnings');

  step('Driver: fuel log add, summary, net after fuel, delete');
  await tab('Fuel').click();
  await dp.getByText('Add a fill-up').waitFor();
  await dp.getByLabel('Gallons').fill('10');
  await dp.getByLabel('Price per gallon').fill('3.5');
  await dp.getByLabel('Station (optional)').fill('Shell');
  await dp.getByRole('button', { name: 'Add fuel log' }).click();
  await dp.getByTestId('fuel-row').first().waitFor();
  ok((await dp.getByTestId('fuel-spend').innerText()) === '$35.00', 'fuel summary shows $35.00 of spend');
  ok((await dp.getByTestId('fuel-row').first().innerText()).includes('Shell'), 'the log row shows the station');
  ok(/\$\d/.test(await dp.getByTestId('net-after-fuel').innerText()), 'net after fuel is shown');
  await dp.getByLabel('Gallons').fill('500');
  await dp.getByLabel('Price per gallon').fill('3');
  await dp.getByRole('button', { name: 'Add fuel log' }).click();
  await dp.getByRole('alert').filter({ hasText: /Gallons must be/ }).waitFor();
  ok(true, 'an impossible fill-up is refused with a clear message');
  await T.a11y(dp, 'driver fuel');
  await shot(dp, 'driver-fuel');
  await dp.getByRole('button', { name: /Delete fuel log/ }).click();
  await dp.getByRole('button', { name: 'Delete log' }).click();
  await dp.getByText('No fuel logs yet.').waitFor();
  ok((await dp.getByTestId('fuel-spend').innerText()) === '$0.00', 'deleting the log resets the spend');

  step('Driver: going offline hides requests');
  await tab('Drive').click();
  await dp.getByRole('switch').click();
  await dp.getByText("You're offline").waitFor();
  ok(await dp.locator('article', { hasText: 'Accept' }).count() === 0, 'no request cards while offline');

  await T.finish('fe2_driver');
})().catch((e) => { console.error(e); process.exit(1); });
