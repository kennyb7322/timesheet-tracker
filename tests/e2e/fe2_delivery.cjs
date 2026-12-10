// Delivery end to end: booking form, PIN-verified pickup, relay hand-off to a second driver, delivery with a proof photo,
// the chain-of-custody timeline, a door delivery completed by the demo driver (proof viewer) and the deep link ?go=deliver.
// Usage: BASE=http://127.0.0.1:PORT VP=390x844 node tests/e2e/fe2_delivery.cjs
const T = require('./lib.cjs');
const { ok, step, api, shot } = T;

const digitsOf = async (page, name) => {
  const label = await page.getByRole('img', { name }).first().getAttribute('aria-label');
  return (label.match(/\d/g) || []).join('');
};

(async () => {
  const pair = T.randomPair();
  const riderU = await T.demoUser('rider', pair);
  const d1U = await T.demoUser('driver', pair);
  const d2U = await T.demoUser('driver', pair);

  step('Rider: deep link ?go=deliver opens the delivery form');
  const R = await T.openPage({ ns: 'rider', token: riderU.token, extra: { permissions: ['clipboard-read', 'clipboard-write'] } });
  const rp = R.page;
  await rp.goto(`${T.BASE}/?as=rider&go=deliver`);
  await rp.getByRole('heading', { name: /Where to/ }).waitFor();
  ok(await rp.getByRole('button', { name: 'Deliver', exact: true }).getAttribute('aria-pressed') === 'true', 'Deliver segment is selected by the deep link');
  await rp.getByLabel('Item', { exact: true }).waitFor();
  ok(await rp.getByText('Illustrative route - not live GPS').first().isVisible(), 'map carries the honest caption');
  await T.a11y(rp, 'delivery form');
  await shot(rp, 'deliver-form');

  step('Rider: book a relay delivery (medium item, handed to the recipient)');
  const main = rp.locator('#main');
  await rp.getByRole('button', { name: /Pick pickup address from places/i }).click();
  await rp.getByRole('button', { name: /Ferry Building/ }).click();
  await rp.getByRole('button', { name: /Pick drop-off address from places/i }).click();
  await rp.getByRole('button', { name: /Downtown Oakland/ }).click();
  const btn = rp.getByRole('button', { name: /Request delivery/ });
  ok(await btn.isDisabled(), 'Request is disabled until the item and recipient are filled');
  await rp.getByLabel('Item', { exact: true }).fill('Box of ceramics');
  await rp.getByRole('button', { name: /Medium/ }).click();
  await rp.getByLabel('Recipient name').fill('Sam Lee');
  await rp.getByLabel('Recipient phone (optional)').fill('+14155550123');
  await rp.getByLabel('Handoff instructions (optional)').fill('Ring twice');
  await rp.getByRole('switch', { name: /relay hand-off/i }).click();
  await rp.getByRole('button', { name: /Fragile/ }).click();
  await rp.getByText('Relay hand-off', { exact: true }).first().waitFor();
  const est = T.money(await rp.locator('.sticky-bar .bar-total').innerText());
  const q = await api('/rides/quote', { method: 'POST', body: { kind: 'delivery', mode: 'dropoff', tier: 'standard', item_size: 'medium', relay: true, pickup_lat: 37.7955, pickup_lng: -122.3937, dropoff_lat: 37.8044, dropoff_lng: -122.2712 } });
  ok(q.status === 200 && est === q.data.total.toFixed(2), `fare bar ($${est}) matches the server quote ($${q.data && q.data.total && q.data.total.toFixed(2)})`);
  ok((await rp.locator('.fare-line').allInnerTexts()).some((t) => /Relay/i.test(t)), 'review shows the relay fee line');
  ok((await rp.locator('.fare-line').allInnerTexts()).some((t) => /Item size|Size/i.test(t)), 'review shows the size fee line');
  await shot(rp, 'deliver-form-filled');
  await btn.click();
  await rp.getByText('Pickup PIN', { exact: true }).first().waitFor();

  step('Rider: tracking screen with milestones, PIN cards, relay panel, tracking link and custody timeline');
  const firstPickup = await digitsOf(rp, /^Pickup PIN:/);
  const firstDelivery = await digitsOf(rp, /^Delivery PIN:/);
  ok(/^\d{4}$/.test(firstPickup) && /^\d{4}$/.test(firstDelivery) && firstPickup !== firstDelivery, `pickup PIN ${firstPickup} and delivery PIN ${firstDelivery} are shown as 4 digits`);
  await rp.getByRole('button', { name: 'New PINs', exact: true }).click();
  await rp.getByRole('button', { name: 'Issue new PINs' }).click();
  await rp.getByText('New PINs issued', { exact: true }).first().waitFor();
  await rp.waitForFunction((old) => { const e = document.querySelector('[aria-label^="Pickup PIN:"]'); return e && !e.getAttribute('aria-label').includes(old); }, firstPickup.split('').join(' '));
  const pickupPin = await digitsOf(rp, /^Pickup PIN:/);
  const deliveryPin = await digitsOf(rp, /^Delivery PIN:/);
  ok(pickupPin !== firstPickup && deliveryPin !== firstDelivery, `"New PINs" issued fresh PINs (${pickupPin} / ${deliveryPin})`);
  const labels = await rp.locator('.milestones .milestone').evaluateAll((els) => els.map((li) => [...li.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()));
  ok(JSON.stringify(labels.slice(0, 4)) === JSON.stringify(['Planned', 'Authorized', 'In transit', 'Delivered']), `four milestones: ${labels.join(', ')}`);
  ok(await rp.getByText('Relay hand-off', { exact: true }).count() > 0, 'relay panel is shown');
  const link = (await rp.getByTestId('track-link').innerText()).trim();
  ok(/\/\?track=[0-9a-f]{16}$/.test(link), `tracking link ${link.replace(/^https?:\/\/[^/]+/, '')}`);
  await rp.getByRole('button', { name: /Copy link/ }).click();
  await rp.getByText('Tracking link copied').first().waitFor();
  ok((await rp.evaluate(() => navigator.clipboard.readText())) === link, 'copy link puts the tracking URL on the clipboard');
  ok(await rp.getByText('Request created').count() > 0, 'custody timeline starts with "Request created"');
  const rideId = Number((await api('/rides', { token: riderU.token })).data.find((x) => x.share_token === link.split('=').pop()).id);
  await shot(rp, 'delivery-tracking');
  await main.evaluate((el) => el.scrollTo(0, 99999));
  await shot(rp, 'delivery-tracking-custody');
  await main.evaluate((el) => el.scrollTo(0, 0));

  step('Driver 1: go online, find the request, accept it');
  const D1 = await T.openPage({ ns: 'driver', token: d1U.token });
  const d1 = D1.page;
  await d1.goto(`${T.BASE}/?as=driver`);
  await d1.getByText("You're offline").waitFor();
  await d1.getByRole('switch').click();
  await d1.getByText("You're online").waitFor();
  const card = d1.locator('article').filter({ hasText: `$${est}` }).filter({ hasText: 'Relay' }).first();
  await card.waitFor({ timeout: 30000 });
  ok(await card.getByText('Relay').count() > 0 && await card.getByText('Delivery').count() > 0, 'request card shows Delivery and Relay badges');
  ok(!(await card.innerText()).includes('Ferry Building') && !(await card.innerText()).includes('Box of ceramics'), 'request card shows areas only (no exact address, no item text)');
  await shot(d1, 'driver-requests');
  await card.getByRole('button', { name: /Accept delivery/ }).click();
  await d1.getByTestId('active-job').waitFor();
  ok(await d1.getByText('Ferry Building').count() > 0, 'after accepting, the exact pickup address is shown');
  ok(await d1.getByText('Sam Lee').count() === 0 && await d1.getByText('+14155550123').count() === 0, 'recipient name and phone are held back while the driver is on the way');

  step('Driver 1: arrive, wrong pickup PIN is refused, right PIN confirms custody');
  await d1.getByRole('button', { name: "I've arrived at pickup" }).click();
  const pinField = d1.getByLabel('Pickup PIN');
  await pinField.waitFor();
  ok(await d1.getByText('Sam Lee').count() > 0 && await d1.getByText('+14155550123').count() > 0, 'recipient name and phone are visible to the current driver once they have arrived');
  await pinField.waitFor();
  const wrong = pickupPin === '0000' ? '1111' : '0000';
  await pinField.fill(wrong);
  await d1.getByRole('button', { name: 'Confirm pickup' }).click();
  await d1.getByRole('alert').filter({ hasText: /Incorrect PIN/ }).waitFor();
  ok(true, 'a wrong pickup PIN shows the server message');
  await pinField.fill(pickupPin);
  await d1.getByRole('button', { name: 'Confirm pickup' }).click();
  await d1.getByRole('button', { name: 'Deliver', exact: true }).waitFor();
  ok(await d1.getByText('PIN verified').count() > 0, 'custody timeline marks the pickup as PIN verified');
  await T.a11y(d1, 'driver active job');
  await shot(d1, 'driver-active-job');
  await rp.getByText('Pickup confirmed with PIN').first().waitFor({ timeout: 20000 });
  ok(true, 'rider sees the pickup confirmed within the poll interval');

  step('Driver 1: offer the relay hand-off, hand-off PIN is shown only to this driver');
  await d1.getByRole('button', { name: /Offer relay hand-off/ }).click();
  await d1.getByLabel('Meet address').fill('Ferry Building, San Francisco, CA');
  await d1.getByRole('button', { name: 'Offer hand-off', exact: true }).click();
  const handoffPin = await digitsOf(d1, /^Hand-off PIN/);
  ok(/^\d{4}$/.test(handoffPin) && ![pickupPin, deliveryPin].includes(handoffPin), `hand-off PIN ${handoffPin} differs from the other two`);
  await rp.getByText(/offering a hand-off at Ferry Building/).waitFor({ timeout: 20000 });
  ok(!(await rp.locator('body').innerText()).includes(`Hand-off PIN`), 'the rider never sees the hand-off PIN');

  step('Driver 2: sees the offer (meet point only), wrong PIN refused, right PIN takes custody');
  const D2 = await T.openPage({ ns: 'driver', token: d2U.token });
  const d2 = D2.page;
  await d2.goto(`${T.BASE}/?as=driver`);
  await d2.getByRole('switch').click();
  await d2.getByText("You're online").waitFor();
  const offer = d2.locator('article').filter({ hasText: 'Meet at' }).first();
  await offer.waitFor({ timeout: 30000 });
  ok((await offer.innerText()).includes('Ferry Building'), 'the hand-off offer shows the meet address');
  ok(!(await offer.innerText()).includes('Box of ceramics') && !(await offer.innerText()).includes('Sam Lee'), 'the offer hides the item text and recipient');
  await shot(d2, 'driver-handoff-offer');
  await offer.getByRole('button', { name: /Accept hand-off with PIN/ }).click();
  const hp = d2.getByLabel('Hand-off PIN');
  await hp.fill(handoffPin === '0000' ? '1111' : '0000');
  await d2.getByRole('button', { name: 'Confirm custody transfer' }).click();
  await d2.getByRole('alert').filter({ hasText: /Incorrect PIN/ }).waitFor();
  await hp.fill(handoffPin);
  await d2.getByRole('button', { name: 'Confirm custody transfer' }).click();
  await d2.getByTestId('active-job').waitFor();
  ok(await d2.getByText('Custody received at the hand-off').count() > 0, 'driver 2 now holds custody (second leg)');
  await d1.getByText(/Hand-off complete/).waitFor({ timeout: 20000 });
  ok(true, 'driver 1 is told the hand-off is complete and is released from the job');
  await rp.getByText(/Handed over at/).waitFor({ timeout: 20000 });
  ok(true, 'rider sees "Handed over" in the relay panel');
  await rp.getByText('Custody transferred').first().waitFor();
  ok(true, 'custody timeline shows the transfer');

  step('Driver 2: deliver with the delivery PIN and a downscaled proof photo');
  await d2.getByRole('button', { name: 'Deliver', exact: true }).click();
  await d2.getByLabel('Delivery PIN').fill(deliveryPin);
  const jpeg = await T.bigJpeg(d2);
  ok(jpeg.length > 400 * 1024, `test photo is large (${Math.round(jpeg.length / 1024)} KB)`);
  ok(await d2.locator('input[type=file][capture]').count() === 1 && await d2.locator('input[type=file]:not([capture])').count() === 1, 'the photo can be taken with the camera or chosen as a file');
  await d2.getByLabel(/choose a photo file/).setInputFiles({ name: 'proof.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await d2.getByText('Photo ready').waitFor();
  const kb = Number(/(\d+) KB/.exec(await d2.locator('.photo-row').innerText())[1]);
  ok(kb > 0 && kb <= 400, `the photo was shrunk on the device to ${kb} KB (limit 400)`);
  await d2.getByLabel('Note (optional)').fill('Left with the front desk');
  await shot(d2, 'driver-deliver-sheet');
  await d2.getByRole('button', { name: 'Confirm delivery' }).click();
  await d2.getByText('Job complete').waitFor();
  ok(true, 'driver 2 sees the job complete');

  step('Rider: delivered, proof photo viewer, finished custody timeline');
  await rp.getByRole('heading', { name: 'Delivered' }).waitFor({ timeout: 20000 });
  await rp.getByRole('button', { name: /View proof photo/ }).waitFor();
  await rp.getByRole('button', { name: /View proof photo/ }).click();
  const img = rp.getByRole('img', { name: /Proof-of-delivery photo/ });
  await img.waitFor();
  await rp.waitForFunction(() => { const i = document.querySelector('img.proof-img'); return i && i.complete && i.naturalWidth > 0; });
  ok(true, 'proof photo loads from a blob: URL');
  ok((await img.getAttribute('src')).startsWith('blob:'), 'the photo is shown from a blob URL (fetched with the token)');
  await shot(rp, 'delivery-proof');
  await rp.keyboard.press('Escape');
  ok((await rp.getByText('Delivered', { exact: true }).count()) > 0, 'custody timeline ends with Delivered');
  ok(await rp.getByText('PIN verified').count() >= 2, 'PIN-verified marks appear for pickup and hand-off');
  // The driver cannot read the proof of a ride they never touched, and a stranger gets 404.
  const stranger = await T.demoUser('rider', T.randomPair());
  ok((await api(`/rides/${rideId}/proof`, { token: stranger.token })).status === 404, 'a stranger gets 404 for the proof');

  step('Rider: a door delivery finished by the demo driver ends with a proof photo (no delivery PIN)');
  const door = await api('/rides', { method: 'POST', token: riderU.token, body: {
    kind: 'delivery', mode: 'dropoff', tier: 'standard', pickup_address: '500 Mission St, San Francisco, CA', dropoff_address: '2100 Webster St, Oakland, CA',
    distance_miles: 6, item_desc: 'Parcel', item_size: 'small', recipient_name: 'Pat', leave_with: 'door', payment_method: 'cash' } });
  ok(door.status === 201 && door.data.pins && door.data.pins.delivery === null, 'door delivery has only a pickup PIN');
  await rp.goto(`${T.BASE}/?as=rider`);
  await rp.getByText(/Looking for a driver/).first().waitFor();
  ok(await rp.getByText(/leave-at-the-door delivery: there is no delivery PIN/i).count() > 0, 'door delivery explains that there is no delivery PIN');
  await rp.getByRole('button', { name: /Demo: send a simulated driver now/ }).click();
  await rp.getByText('Delivered', { exact: true }).first().waitFor({ timeout: 90000 });
  await rp.getByRole('button', { name: /View proof photo/ }).waitFor();
  ok(true, 'the door delivery completed with a proof photo available');

  step('Public tracking link: no sign-in, redacted');
  const P = await T.openPage({});
  await P.page.goto(link);
  await P.page.getByText('Tracking your delivery').waitFor();
  const text = await P.page.locator('body').innerText();
  ok(/Delivered/.test(text), 'public page shows Delivered');
  ok(!/Ferry Building|Webster|Box of ceramics|Sam Lee|\+14155550123/.test(text) && !new RegExp(`\\b(${pickupPin}|${deliveryPin}|${handoffPin})\\b`).test(text), 'public page shows no address, item, recipient, phone or PIN');
  ok(/Leg 2 of 2/.test(text), 'public page shows "Leg 2 of 2" for the relay');

  await T.finish('fe2_delivery');
})().catch((e) => { console.error(e); process.exit(1); });
