// demo.html: two phone frames side by side (rider left, driver right), each auto-signed-in with a throwaway demo account in one shared
// partition, with the caption, the pair id and the "Add a second driver" link. Usage: BASE=... VP=... node tests/e2e/fe2_demo.cjs
const T = require('./lib.cjs');
const { ok, step, api, shot } = T;

(async () => {
  step('Auth page links to the side-by-side demo');
  const A = await T.openPage({});
  await A.page.goto(`${T.BASE}/`);
  await A.page.getByRole('link', { name: /Side-by-side demo/ }).waitFor();
  ok((await A.page.getByRole('link', { name: /Side-by-side demo/ }).getAttribute('href')) === '/demo.html', 'the Auth page has a "Side-by-side demo" link');

  step('demo.html shows a rider frame and a driver frame, both signed in');
  const D = await T.openPage({});
  const page = D.page;
  await page.goto(`${T.BASE}/demo.html`);
  await page.locator('#frame-rider').waitFor();
  const rider = page.frameLocator('#frame-rider');
  const driver = page.frameLocator('#frame-driver');
  await rider.getByRole('heading', { name: /Where to/ }).waitFor({ timeout: 30000 });
  ok(true, 'the left frame is the rider app, signed in');
  await driver.getByText("You're offline").waitFor({ timeout: 30000 });
  ok(true, 'the right frame is the driver app, signed in');
  const srcs = await page.locator('iframe').evaluateAll((fs) => fs.map((f) => f.getAttribute('src')));
  ok(/^\/\?as=rider&pair=[0-9a-f]{16}$/.test(srcs[0]) && /^\/\?as=driver&pair=[0-9a-f]{16}$/.test(srcs[1]), `frame URLs: ${srcs.join('  ')}`);
  const pair = (await page.locator('#demo-pair').innerText()).trim();
  ok(/^[0-9a-f]{16}$/.test(pair) && srcs.every((s) => s.endsWith(`pair=${pair}`)), `both frames share the pair ${pair}`);
  const href = await page.locator('#second-driver').getAttribute('href');
  ok(href === `/?as=driver&pair=${pair}`, 'the "Add a second driver" link joins the same pair');
  const caption = await page.locator('.demo-caption').innerText();
  ok(/Demo - no money moves\. Please do not enter real personal data\./.test(caption), 'the caption carries the demo copy line');
  ok(/rider/i.test(caption) && /driver/i.test(caption), 'the caption explains the two frames');
  ok(await rider.locator('.demo-ribbon').count() === 1 && await driver.locator('.demo-ribbon').count() === 1, 'each frame shows the Demo ribbon');
  ok((await T.hOverflow(page)) <= 0, 'the demo page has no horizontal scroll');
  const box = await page.locator('.demo-frame').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; }));
  if (T.VIEWPORT.width >= 1000) ok(box[0][1] === box[1][1] && box[0][0] < box[1][0], 'on a wide screen the frames sit side by side');
  else ok(box[1][1] > box[0][1], 'on a narrow screen the frames stack');
  await shot(page, 'demo-side-by-side');

  step('The two frames share one partition: a rider request reaches the driver frame');
  const tokens = await page.evaluate(() => ({ rider: localStorage.getItem('rb_token.rider'), driver: localStorage.getItem('rb_token.driver') }));
  ok(!!tokens.rider && !!tokens.driver && tokens.rider !== tokens.driver, 'each frame stored its own token (rb_token.rider / rb_token.driver)');
  await driver.getByRole('switch').click();
  await driver.getByText("You're online").waitFor();
  const made = await api('/rides', { method: 'POST', token: tokens.rider, body: {
    kind: 'ride', mode: 'dropoff', tier: 'standard', pickup_address: '1 Demo Way, San Francisco, CA', dropoff_address: '2 Demo Way, Oakland, CA', distance_miles: 11.5, passengers: 1, consent: true, payment_method: 'cash' } });
  ok(made.status === 201, 'the rider frame account created a ride');
  const fare = `$${made.data.fare_estimate.toFixed(2)}`;
  await driver.locator('article').filter({ hasText: fare }).first().waitFor({ timeout: 30000 });
  ok(true, `the driver frame lists the rider's request (${fare})`);
  await rider.getByText(/Looking for a driver/).first().waitFor({ timeout: 30000 }).catch(() => {});
  await driver.locator('article').filter({ hasText: fare }).first().getByRole('button', { name: /Accept ride/ }).click();
  await driver.getByTestId('active-job').waitFor();
  await rider.getByText(/Your driver|Driver/).first().waitFor({ timeout: 30000 });
  ok(true, 'accepting in the driver frame updates the rider frame');
  await shot(page, 'demo-side-by-side-job');

  step('Reload keeps the same accounts and pair');
  await page.reload();
  await page.locator('#frame-rider').waitFor();
  ok((await page.locator('#demo-pair').innerText()).trim() === pair, 'the pair survives a reload');

  await T.finish('fe2_demo');
})().catch((e) => { console.error(e); process.exit(1); });
