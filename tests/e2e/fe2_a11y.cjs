// Accessibility of the delivery, driver and tracking screens in BOTH themes: text contrast, 44px targets, labelled 16px inputs,
// no horizontal scroll, visible focus ring, reduced motion. Usage: BASE=... VP=... node tests/e2e/fe2_a11y.cjs
const T = require('./lib.cjs');
const { ok, step, api } = T;

(async () => {
  const pair = T.randomPair();
  const rider = await T.demoUser('rider', pair);
  const rider2 = await T.demoUser('rider', pair);
  const d1 = await T.demoUser('driver', pair);
  const d2 = await T.demoUser('driver', pair);

  // A relay delivery in transit with a logged problem (driver 1), plus open requests for driver 2.
  const A = await api('/rides', { method: 'POST', token: rider.token, body: {
    kind: 'delivery', mode: 'dropoff', tier: 'standard', pickup_address: '12 Pine St, San Francisco, CA', dropoff_address: '88 Oak St, Oakland, CA', distance_miles: 7,
    item_desc: 'Ceramic vase', item_size: 'medium', recipient_name: 'Sam Lee', recipient_phone: '+14155550123', handoff_instructions: 'Ring twice', leave_with: 'recipient', relay: true, payment_method: 'cash', preferences: ['fragile'] } });
  await api('/drivers/online', { method: 'POST', token: d1.token, body: { is_online: true, lat: 37.78, lng: -122.41 } });
  await api(`/rides/${A.data.id}/accept`, { method: 'POST', token: d1.token, body: {} });
  await api(`/rides/${A.data.id}/status`, { method: 'POST', token: d1.token, body: { status: 'arriving' } });
  await api(`/rides/${A.data.id}/pickup`, { method: 'POST', token: d1.token, body: { pin: A.data.pins.pickup } });
  await api(`/rides/${A.data.id}/exception`, { method: 'POST', token: d1.token, body: { reason: 'Recipient not available' } });
  const tomorrow = new Date(Date.now() + 26 * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  await api('/rides', { method: 'POST', token: rider2.token, body: { kind: 'ride', mode: 'dropoff', tier: 'standard', pickup_address: '1 A St, San Francisco, CA', dropoff_address: '2 B St, Oakland, CA', distance_miles: 8, passengers: 1, consent: true, payment_method: 'cash', scheduled_time: tomorrow } });
  const track = A.data.share_token;

  for (const theme of ['dark', 'light']) {
    const light = theme === 'light';
    step(`${theme} theme: rider delivery tracking, delivery form`);
    const R = await T.openPage({ ns: 'rider', token: rider.token, light });
    const rp = R.page;
    await rp.goto(`${T.BASE}/?as=rider`);
    await rp.getByText('Pickup PIN', { exact: true }).first().waitFor();
    await rp.getByText('Delivery issue reported').first().waitFor();
    ok(await rp.evaluate(() => document.documentElement.getAttribute('data-theme')) === theme, `${theme} theme is applied`);
    let bad = await T.contrastIssues(rp);
    ok(bad.length === 0, `delivery tracking contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
    await T.a11y(rp, `delivery tracking (${theme})`);
    await rp.getByRole('button', { name: /Book another/ }).click();
    await rp.getByRole('button', { name: 'Deliver', exact: true }).click();
    await rp.getByLabel('Item', { exact: true }).waitFor();
    await rp.getByRole('switch', { name: /relay hand-off/i }).click();
    bad = await T.contrastIssues(rp);
    ok(bad.length === 0, `delivery form contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
    await T.a11y(rp, `delivery form (${theme})`);
    await rp.getByRole('button', { name: 'Freight', exact: true }).click();
    await rp.getByLabel('What is being moved? (optional)').waitFor();
    bad = await T.contrastIssues(rp);
    ok(bad.length === 0, `freight form contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);

    step(`${theme} theme: driver active job and sheets`);
    const D1 = await T.openPage({ ns: 'driver', token: d1.token, light });
    const p1 = D1.page;
    await p1.goto(`${T.BASE}/?as=driver`);
    await p1.getByTestId('active-job').waitFor();
    bad = await T.contrastIssues(p1);
    ok(bad.length === 0, `driver active job contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
    await p1.getByRole('button', { name: 'Deliver', exact: true }).click();
    await p1.getByRole('dialog').waitFor();
    await p1.waitForTimeout(400);
    bad = await T.contrastIssues(p1);
    ok(bad.length === 0, `deliver sheet contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
    await T.a11y(p1, `deliver sheet (${theme})`);
    await p1.keyboard.press('Escape');
    await p1.getByRole('button', { name: /Offer relay hand-off/ }).click();
    await p1.getByLabel('Meet address').fill('Ferry Building, San Francisco, CA');
    await p1.getByRole('button', { name: 'Offer hand-off', exact: true }).click();
    await p1.getByRole('img', { name: /^Hand-off PIN/ }).waitFor();
    bad = await T.contrastIssues(p1);
    ok(bad.length === 0, `hand-off PIN panel contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
    await T.a11y(p1, `hand-off PIN panel (${theme})`);
    await api(`/rides/${A.data.id}/handoff/cancel`, { method: 'POST', token: d1.token, body: {} });

    step(`${theme} theme: driver requests, earnings, fuel, vehicles`);
    // The preferred driver must be live when the rider picks them, so driver 2 goes online first (fresh request each theme: 120 s window).
    await api('/drivers/online', { method: 'POST', token: d2.token, body: { is_online: true, lat: 37.78, lng: -122.41 } });
    const pref = await api('/rides', { method: 'POST', token: rider2.token, body: {
      kind: 'delivery', mode: 'dropoff', tier: 'standard', pickup_address: '3 C St, San Francisco, CA', dropoff_address: '4 D St, Oakland, CA', distance_miles: 5, item_desc: 'Box', item_size: 'large',
      recipient_name: 'Kim', relay: true, preferred_driver_id: d2.user.id, payment_method: 'cash' } });
    ok(pref.status === 201, `a request that prefers driver 2 was created (${pref.status})`);
    const D2 = await T.openPage({ ns: 'driver', token: d2.token, light });
    const p2 = D2.page;
    await p2.goto(`${T.BASE}/?as=driver`);
    await p2.getByText("You're online").waitFor();
    await p2.locator('article').filter({ hasText: 'Scheduled' }).first().waitFor({ timeout: 30000 });
    await p2.locator('article').filter({ hasText: 'Preferred for you' }).first().waitFor({ timeout: 30000 });
    bad = await T.contrastIssues(p2);
    ok(bad.length === 0, `driver requests contrast (${theme})${bad.length ? `: ${bad.slice(0, 5).join('; ')}` : ''}`);
    await T.a11y(p2, `driver requests (${theme})`);
    for (const tabName of ['Earnings', 'Fuel', 'Account']) {
      await p2.locator('.bottom-nav').getByRole('button', { name: tabName, exact: true }).click();
      await p2.waitForTimeout(350);
      bad = await T.contrastIssues(p2);
      ok(bad.length === 0, `driver ${tabName.toLowerCase()} contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
      await T.a11y(p2, `driver ${tabName.toLowerCase()} (${theme})`);
    }

    await api(`/rides/${pref.data.id}/cancel`, { method: 'POST', token: rider2.token, body: {} });

    step(`${theme} theme: public tracking page`);
    const P = await T.openPage({ light });
    await P.page.goto(`${T.BASE}/?track=${track}`);
    await P.page.getByText('Delivery issue reported').first().waitFor();
    bad = await T.contrastIssues(P.page);
    ok(bad.length === 0, `public tracking contrast (${theme})${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
    await T.a11y(P.page, `public tracking (${theme})`);
    await R.ctx.close(); await D1.ctx.close(); await D2.ctx.close(); await P.ctx.close();
  }

  step('Focus ring and reduced motion');
  const M = await T.openPage({ ns: 'rider', token: rider.token, extra: { reducedMotion: 'reduce' } });
  await M.page.goto(`${T.BASE}/?as=rider`);
  await M.page.getByText('Pickup PIN', { exact: true }).first().waitFor();
  const motion = await M.page.evaluate(() => {
    const dash = document.querySelector('.map-route-dash');
    const car = document.querySelector('.map-car');
    return { dash: dash ? parseFloat(getComputedStyle(dash).animationDuration) : 0, car: car ? parseFloat(getComputedStyle(car).transitionDuration) : 0, hasDash: !!dash };
  });
  ok(motion.hasDash && motion.dash < 0.01, 'the route animation is switched off for reduced motion');
  ok(motion.car < 0.01, 'the car glide is switched off for reduced motion');
  await M.page.keyboard.press('Tab');
  await M.page.keyboard.press('Tab');
  const ring = await M.page.evaluate(() => { const e = document.activeElement; const cs = getComputedStyle(e); return { w: parseFloat(cs.outlineWidth), s: cs.outlineStyle }; });
  ok(ring.s !== 'none' && ring.w >= 2, `keyboard focus shows a ${ring.w}px outline`);

  await T.finish('fe2_a11y');
})().catch((e) => { console.error(e); process.exit(1); });
