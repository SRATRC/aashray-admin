// The bus coordinator: no staff login. They sign in with a code on WhatsApp and see only their own bus.
import { test, expect, saw } from '../test.mjs';

const LOGIN = '/admin/travel/coordinatorLogin.html';
const DASHBOARD = '/admin/travel/coordinatorDashboard.html';
const DADAR = 'Dadar (Swaminarayan Temple)';
const people = (page) => page.locator('#passengerTable tbody tr');
const value = (page, box, label) => page.locator(`${box} .info-row`).filter({ hasText: label }).locator('.info-value');

// The test backend never clears the sign-in codes between tests, so each test does.
test.beforeEach(async ({ db }) => {
  await db(`CREATE TABLE IF NOT EXISTS coordinator_login_otp (id CHAR(36) PRIMARY KEY, mobno VARCHAR(255) NOT NULL, otp VARCHAR(255) NOT NULL,
    expires_at DATETIME NOT NULL, verified TINYINT(1) DEFAULT 0, attempts INT DEFAULT 0, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)`);
  await db('DELETE FROM coordinator_login_otp');
});

const post = async (api, path, body) => api('POST', `/coordinator/${path}`, body);
const codes = async (sent) => (await sent()).whatsapp.filter((m) => m.template === 'coordinator_login_otp');
async function lastCode(sent, count = 1) {
  await expect.poll(async () => (await codes(sent)).length).toBe(count);
  return (await codes(sent)).at(-1).text[0];
}

/** Gives the world's bus two passengers with real stop names, and Hetal as its coordinator. */
async function fillBus(db, world) {
  await db('UPDATE travel_bus_stops SET stop_name = ?', [DADAR]);
  await db("INSERT INTO travel_bus_passengers (id, bus_group_id, bookingid, boarded, createdAt, updatedAt) SELECT 'seat-kishor', id, ?, 0, NOW(), NOW() FROM travel_bus_group", [world.bookings.kishorTravel]);
}
async function token(api, sent, person) {
  expect((await post(api, 'send-otp', { mobno: person.phone })).status).toBe(200);
  const done = await post(api, 'verify-otp', { mobno: person.phone, otp: await lastCode(sent) });
  expect(done.status).toBe(200);
  return done.body.token;
}
async function openDashboard(page, stack, signedIn) {
  await page.goto(stack.panel + LOGIN);
  await page.evaluate((t) => sessionStorage.setItem('coordinatorToken', t), signedIn);
  await page.goto(stack.panel + DASHBOARD);
  return page;
}
async function signedIn(page, stack, api, sent, db, world) {
  await fillBus(db, world);
  await openDashboard(page, stack, await token(api, sent, world.people.hetal));
  await expect(people(page)).toHaveCount(2);
  return page;
}

test('the coordinator signs in with the code sent on WhatsApp and lands on their bus', async ({ staff, stack, db, sent, world }) => {
  const page = await staff('travelAdmin', '/admin/travel/index.html');
  await fillBus(db, world);
  await page.getByRole('link', { name: 'Coordinator Login' }).click();
  await page.locator('#mobno').fill(world.people.hetal.phone);
  await page.locator('#sendOtpBtn').click();
  await saw(page, 'OTP sent successfully');
  const code = await lastCode(sent);
  expect(code).toMatch(/^\d{6}$/);
  expect((await codes(sent))[0].to).toBe(`91${world.people.hetal.phone}`);
  await page.locator('#otp').fill(code);
  await page.locator('#verifyOtpBtn').click();
  await saw(page, 'Login successful');
  await page.waitForURL(`${stack.panel}${DASHBOARD}`);
  await expect(value(page, '#coordinatorInfo', 'Name')).toHaveText('Hetal Desai');
  await expect(value(page, '#busInfo', 'Bus')).toHaveText('Bus 1');
  await expect(value(page, '#busInfo', 'Route')).toContainText(`${DADAR}`);
  await expect(value(page, '#busSummary', 'Total Capacity')).toHaveText('40');
  await expect(value(page, '#busSummary', 'Remaining Seats')).toHaveText('38');
  const kishor = people(page).filter({ hasText: 'Kishor Shah' });
  await expect(kishor).toContainText(/Dadar[\s\S]*07:00[\s\S]*Research Centre[\s\S]*1 Suitcase[\s\S]*window seat/);
  await expect(kishor.getByRole('link', { name: /Call/ })).toHaveAttribute('href', new RegExp(`tel:${world.people.kishor.phone}`));
  await expect(kishor.getByRole('link', { name: /WhatsApp/ })).toHaveAttribute('href', new RegExp(`wa\\.me/91${world.people.kishor.phone}`));
});

test('numbers that are not a coordinator get no code', async ({ page, stack, sent, world }) => {
  await page.goto(stack.panel + LOGIN);
  const ask = async (phone, message) => {
    page.dialogs.length = 0;
    await page.locator('#mobno').fill(phone);
    await page.locator('#sendOtpBtn').click();
    await saw(page, message);
  };
  await ask('', 'Enter mobile number');
  await ask('5999999999', 'Coordinator not found');
  await ask(world.people.asha.phone, 'Travel booking not found');
  await ask(world.people.kishor.phone, 'You are not assigned as coordinator');
  await expect(page.locator('#otpSection')).toBeHidden();
  expect(await codes(sent)).toEqual([]);
});

test('a wrong code is refused, and five wrong tries block the right one', async ({ page, stack, sent, world }) => {
  await page.goto(stack.panel + LOGIN);
  await page.locator('#mobno').fill(world.people.hetal.phone);
  await page.locator('#sendOtpBtn').click();
  const code = await lastCode(sent);
  const attempt = async (otp, message) => {
    page.dialogs.length = 0;
    await page.locator('#otp').fill(otp);
    await page.locator('#verifyOtpBtn').click();
    await saw(page, message);
  };
  await expect(page.locator('#otpSection')).toBeVisible();
  await attempt('', 'Enter OTP');
  const wrong = code === '111111' ? '222222' : '111111';
  for (let i = 1; i <= 4; i++) await attempt(wrong, 'Invalid OTP');
  await attempt(wrong, 'OTP blocked');
  await attempt(code, 'Invalid OTP');
  expect(await page.evaluate(() => sessionStorage.getItem('coordinatorToken'))).toBeNull();
});

test('a code stops working after five minutes, and only five codes go out in ten', async ({ api, stack, sent, world, watched }) => {
  const mobno = world.people.hetal.phone;
  for (let i = 0; i < 5; i++) expect((await post(api, 'send-otp', { mobno })).status).toBe(200);
  const code = await lastCode(sent, 5);
  expect((await post(api, 'send-otp', { mobno })).body.message).toBe('Too many OTP requests. Try again later.');
  await stack.control('POST /clock', { hours: 0.1 });
  expect((await post(api, 'verify-otp', { mobno, otp: code })).body.message).toBe('OTP expired');
});

test('without a login the dashboard sends the person to the sign-in page', async ({ page, stack }) => {
  await page.goto(stack.panel + DASHBOARD);
  await saw(page, 'Please login first');
  await page.waitForURL(`${stack.panel}${LOGIN}`);
  await openDashboard(page, stack, 'an-old-or-broken-token');
  await page.waitForURL(`${stack.panel}${LOGIN}`);
});

test('the coordinator ticks people aboard, can undo it, and filters who is left', async ({ page, stack, api, sent, db, world }) => {
  await signedIn(page, stack, api, sent, db, world);
  const kishor = people(page).filter({ hasText: 'Kishor Shah' });
  await kishor.getByRole('button', { name: 'Mark Boarded' }).click();
  await expect(kishor).toContainText('🟢 Boarded');
  await expect(value(page, '#busSummary', 'Boarded')).toHaveText('1');
  await expect(value(page, '#busSummary', 'Pending')).toHaveText('1');
  const [seat] = await db("SELECT boarded, boarded_at FROM travel_bus_passengers WHERE id = 'seat-kishor'");
  expect(seat.boarded).toBe(1);
  expect(seat.boarded_at).not.toBeNull();

  await page.locator('#boardingFilter').selectOption('boarded');
  await expect(people(page)).toHaveCount(1);
  await page.locator('#boardingFilter').selectOption('pending');
  await expect(people(page)).toContainText('Hetal Desai');
  await page.locator('#boardingFilter').selectOption('all');
  await page.locator('#passengerSearch').fill(world.people.kishor.phone);
  await expect(people(page)).toHaveCount(1);
  await page.locator('#passengerSearch').fill('nobody');
  await expect(people(page)).toHaveText(['No passengers assigned']);
  await page.locator('#passengerSearch').fill('');

  await kishor.getByRole('button', { name: 'Undo' }).click();
  await expect(kishor).toContainText('🔴 Pending');
  expect((await db("SELECT boarded_at FROM travel_bus_passengers WHERE id = 'seat-kishor'"))[0].boarded_at).toBeNull();
});

test('a lost connection while boarding shows an error', async ({ page, stack, api, sent, db, world }) => {
  await signedIn(page, stack, api, sent, db, world);
  await stack.control('POST /network', { mode: 'down', match: '/coordinator/' });
  await people(page).first().getByRole('button', { name: 'Mark Boarded' }).click();
  await saw(page, /fetch/i);
  page.dialogs.length = 0;
  await page.reload();
  await saw(page, /fetch/i);
  expect((await db('SELECT SUM(boarded) AS n FROM travel_bus_passengers'))[0].n).toBe(0);
});

test('a coordinator of two buses switches between them and logs out', async ({ page, stack, api, sent, db, world }) => {
  await db(
    `INSERT INTO travel_db (bookingid, cardno, date, pickup_point, drop_point, type, luggage, total_people, status, leaving_post_adhyayan, updatedBy, createdAt, updatedAt)
     VALUES ('trip-back', ?, DATE_ADD(?, INTERVAL 3 DAY), 'Research Centre', ?, 'Regular', 'None', 1, 'confirmed', 0, 'USER', NOW(), NOW())`,
    [world.people.hetal.cardno, world.today, DADAR]
  );
  const made = await api('POST', '/admin/travel/bus-group', {
    event_date: new Date(Date.parse(world.today) + 3 * 86400e3).toISOString().slice(0, 10), bus_name: 'Return Bus', capacity: 12,
    stops: [{ stop_name: 'Research Centre', timing: '13:00' }, { stop_name: DADAR, timing: '17:00' }]
  }, 'travelAdmin');
  await db("UPDATE travel_bus_group SET coordinator_bookingid = 'trip-back' WHERE id = ?", [made.body.data.id]);
  await openDashboard(page, stack, await token(api, sent, world.people.hetal));
  await expect(page.locator('#busSelector option')).toHaveCount(2);
  const back = await page.locator('#busSelector option').filter({ hasText: 'Return Bus' }).getAttribute('value');
  await page.locator('#busSelector').selectOption(back);
  await expect(value(page, '#busSummary', 'Total Capacity')).toHaveText('12');
  await expect(people(page)).toContainText(/Research Centre[\s\S]*17:00[\s\S]*Dadar/);
  await page.getByText('Logout').click();
  await page.waitForURL(`${stack.panel}${LOGIN}`);
  expect(await page.evaluate(() => sessionStorage.getItem('coordinatorToken'))).toBeNull();
});

test('a coordinator cannot board people on a bus that is not theirs', async ({ stack, api, sent, db, world, watched }) => {
  await db("INSERT INTO travel_bus_group (id, event_date, bus_name, capacity, createdAt, updatedAt) VALUES ('other-bus', ?, 'Other Bus', 10, NOW(), NOW())", [world.today]);
  await db("INSERT INTO travel_bus_passengers (id, bus_group_id, bookingid, boarded, createdAt, updatedAt) VALUES ('other-seat', 'other-bus', ?, 0, NOW(), NOW())", [world.bookings.devTravel]);
  const mine = await token(api, sent, world.people.hetal);
  const board = (authorization) =>
    fetch(`${stack.url}/api/v1/coordinator/boarding-status`, {
      method: 'PUT', headers: { 'content-type': 'application/json', ...(authorization && { authorization }) }, body: JSON.stringify({ passenger_id: 'other-seat', boarded: true })
    }).then((r) => r.status);
  expect(await board()).toBe(401);
  expect(await board('Bearer nonsense')).toBe(401);
  expect(await board(`Bearer ${mine}`)).toBe(403);
  expect((await db("SELECT boarded FROM travel_bus_passengers WHERE id = 'other-seat'"))[0].boarded).toBe(0);
});

test('the coordinator can scan a passenger\'s card to board them', async ({ page, stack, api, sent, db, world, camera }) => {
  test.fail(true, 'known: the dashboard has card-scanning code but no button that starts the scanner');
  await signedIn(page, stack, api, sent, db, world);
  await page.getByRole('button', { name: /scan/i }).click({ timeout: 2000 });
  await camera(page, world.people.kishor.cardno);
  await saw(page, 'Kishor Shah boarded');
});
