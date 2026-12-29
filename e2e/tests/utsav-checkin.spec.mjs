// The day of the Utsav: scanning cards at the door and the food counter, and the check-in report.
import { test, expect, saw } from '../test.mjs';
import { day, download, row } from './utsav.helpers.mjs';

// The computer's built-in barcode reader sees nothing here; the page's own reader does.
test.beforeEach(({ context }) => context.addInitScript(() => delete window.BarcodeDetector));

const booking = async (db, id) => (await db('SELECT status FROM utsav_booking WHERE bookingid = ?', [id]))[0].status;
const status = (page) => page.locator('#qr-status');

/** Holds a card up, waits for the answer, takes it away and waits for the scanner to be ready again. */
async function scan(page, camera, card, answer) {
  await camera(page, card);
  await expect(status(page)).toContainText(answer);
  await camera(page, null);
  await expect(status(page)).toHaveText('Ready to scan...');
}

test('gate staff scan cards in, and are told why someone cannot enter', async ({ staff, world, db, camera, sent }) => {
  const { kishor, bhavin, nitin } = world.people;
  const page = await staff('utsavAdmin', '/admin/utsav/utsavReport.html?location=Research%20Centre');
  const line = row(page, world.events.utsavNow.name);
  await line.locator('.row-toggle').click();
  await page.getByRole('link', { name: /Checkin Scanner/ }).filter({ visible: true }).click();
  await expect(status(page)).toHaveText('Ready to scan...');

  await scan(page, camera, `cardnumber=${kishor.cardno}`, 'updated to checkedin');
  expect(await booking(db, world.bookings.kishorUtsav)).toBe('checkedin');
  await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain(kishor.phone);
  await scan(page, camera, kishor.cardno, 'Already checked in');
  await scan(page, camera, nitin.cardno, 'Booking not found');
  await scan(page, camera, 'cardnumber=', 'Ready to scan');

  await page.goto(page.url().replace('utsavid=3', 'utsavid=1'));
  await expect(status(page)).toHaveText('Ready to scan...');
  await scan(page, camera, bhavin.cardno, "haven't paid");
  expect(await booking(db, world.bookings.bhavinUtsav)).toBe('pending');
});

test('scans made without a connection wait on the device and are sent later, once', async ({ staff, world, db, camera, context, stack }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/utsavCheckin.html?utsavid=3');
  await expect(status(page)).toHaveText('Ready to scan...');
  await context.setOffline(true);
  await expect(page.locator('#network-badge')).toContainText('Offline');
  await scan(page, camera, world.people.kishor.cardno, 'Saved Offline');
  await scan(page, camera, world.people.kishor.cardno, 'Already Queued');
  await scan(page, camera, world.people.nitin.cardno, 'Saved Offline');
  await expect(page.locator('#queue-count')).toHaveText('2 Pending Scans');
  await context.setOffline(false);
  await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
  expect(await booking(db, world.bookings.kishorUtsav)).toBe('checkedin');

  // The server cannot be reached although the device thinks it is online.
  await db("UPDATE utsav_booking SET status = 'confirmed' WHERE bookingid = ?", [world.bookings.kishorUtsav]);
  await page.evaluate(() => localStorage.clear());
  await stack.control('POST /network', { mode: 'down', match: '/utsavCheckin' });
  await scan(page, camera, world.people.kishor.cardno, 'Saved Offline');
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
  await stack.control('POST /network', { mode: 'up' });
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
  expect(await booking(db, world.bookings.kishorUtsav)).toBe('checkedin');
});

const meals = (db, p) =>
  db("INSERT INTO food_db (id, cardno, date, breakfast, lunch, dinner, spicy, updatedBy, createdAt, updatedAt) VALUES (UUID(), ?, ?, 1, 1, 1, 0, 't', NOW(), NOW())", [p.cardno, day(0)]);
const at = (page, time) => page.clock.setFixedTime(new Date(`${day(0)}T${time}:00+05:30`));

test('the food counter gives one plate per meal and checks the person in with the first', async ({ staff, world, db, camera }) => {
  const { kishor, nitin } = world.people;
  await meals(db, kishor);
  await db("UPDATE utsav_booking SET roomno = '50A' WHERE bookingid = ?", [world.bookings.kishorUtsav]);
  const page = await staff('utsavAdmin', '/admin/utsav/issuePlateScanUtsav.html');
  await at(page, '08:30');
  await expect(status(page)).toHaveText('Ready to scan...');

  await scan(page, camera, kishor.cardno, `Plate issued to ${kishor.name} • Checked in for ${world.events.utsavNow.name}! (Room: 50A)`);
  expect(await booking(db, world.bookings.kishorUtsav)).toBe('checkedin');
  await scan(page, camera, `cardnumber=${kishor.cardno}`, 'already issued');
  await scan(page, camera, nitin.cardno, /booking not found/i);
  await at(page, '13:00');
  await camera(page, kishor.cardno);
  await expect(status(page)).toHaveText(`✅ Plate issued to ${kishor.name}`);
  await camera(page, null);
  await expect(status(page)).toHaveText('Ready to scan...');
  await at(page, '21:00');
  await scan(page, camera, kishor.cardno, /invalid meal time/i);
  await scan(page, camera, 'cardnumber=', 'Ready to scan');
});

test('plates scanned without a connection are sent later and repeats are dropped', async ({ staff, world, db, camera, context, stack }) => {
  const { kishor, nitin } = world.people;
  await meals(db, kishor);
  const page = await staff('utsavAdmin', '/admin/utsav/issuePlateScanUtsav.html');
  await at(page, '08:30');
  await expect(status(page)).toHaveText('Ready to scan...');
  await context.setOffline(true);
  await expect(page.locator('#network-badge')).toContainText('Offline');
  await scan(page, camera, kishor.cardno, 'Saved Offline');
  await scan(page, camera, kishor.cardno, 'Already Queued');
  await scan(page, camera, nitin.cardno, 'Saved Offline');
  await context.setOffline(false);
  await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
  const plate = async () => (await db('SELECT breakfast_plate_issued b FROM food_db WHERE cardno = ?', [kishor.cardno]))[0].b;
  expect(await plate()).toBe(1);

  await db('UPDATE food_db SET breakfast_plate_issued = 0 WHERE cardno = ?', [kishor.cardno]);
  await page.evaluate(() => localStorage.clear());
  await stack.control('POST /network', { mode: 'down', match: '/utsav/issue' });
  await scan(page, camera, kishor.cardno, 'Saved Offline');
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
  await stack.control('POST /network', { mode: 'up' });
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
  expect(await plate()).toBe(1);
});

const report = (utsav, s) => `/admin/utsav/utsavCheckinReport.html?utsavid=${utsav}&status=${s}`;

test('the check-in report counts who is in, flags fasting, sums up and downloads', async ({ staff, world, db }) => {
  const { chirag, kishor } = world.people;
  await db("INSERT INTO custom_forms (id, title, dept_name, fields, status, slug, event_id, createdBy, createdAt, updatedAt) VALUES (50, 'Tapascharya', 'Raj Sharan', '[]', 'active', 'tapp', 3, 'admin', NOW(), NOW())");
  await db('INSERT INTO custom_form_responses (form_id, cardno, responses, submittedAt, createdAt, updatedAt) VALUES (50, ?, ?, NOW(), NOW(), NOW()), (50, ?, ?, NOW(), NOW(), NOW())', [
    kishor.cardno, JSON.stringify({ tapascharya_matrix: { 'Day 1': 'Upvaas' } }),
    chirag.cardno, JSON.stringify({ tapascharya_matrix: { 'Day 1': 'Aayambil', 'Day 2': 'Aayambil' } })
  ]);
  const page = await staff('utsavAdmin', report(3, 'null'));
  await expect(page.locator('#tableContainer')).toContainText(/Total registrations: 2\s+\|\s+Checked-in already: 1\s+\|\s+Check-in pending: 1/);
  await expect(row(page, kishor.name)).toContainText('Upvaas (Day 1)');
  await expect(row(page, chirag.name)).toContainText('Aayambil (2 days)');
  await page.getByPlaceholder('Search...').fill('kishor');
  await expect(page.locator('#utsavTable tbody tr:visible')).toHaveCount(1);

  await page.getByRole('button', { name: 'Center-wise Summary' }).click();
  await expect(row(page.locator('#centerSummaryModal'), 'Mumbai').locator('td')).toHaveText(['Mumbai', '1', '1']);
  await page.locator('#centerSummaryModal').getByText('×').click();
  await page.getByRole('button', { name: 'View Package Summary' }).click();
  await expect(row(page.locator('#packageSummaryModal'), 'Whole Utsav').locator('td')).toHaveText(['Whole Utsav', '1', '1']);
  await page.locator('#packageSummaryModal .close').click();
  await expect(page.locator('#packageSummaryModal')).toBeHidden();

  const file = await download(page, page.getByRole('button', { name: 'Download All Registrations' }));
  expect(file.name).toBe('utsav_all_bookings.xlsx');
  expect(file.first.map((r) => [r.name, r.checkin_status]).sort()).toEqual([[chirag.name, 'yes'], [kishor.name, 'no']]);
});

test('staff check someone in by hand, after being asked, or are told why not', async ({ staff, world, db }) => {
  const { kishor } = world.people;
  const page = await staff('utsavAdmin', report(3, 'confirmed'));
  const link = row(page, kishor.name).getByRole('link', { name: 'Manual Checkin' });
  page.answer = false;
  await link.click();
  await saw(page, `manually check in card: ${kishor.cardno}`);
  expect(await booking(db, world.bookings.kishorUtsav)).toBe('confirmed');

  await db("UPDATE utsav_booking SET status = 'pending' WHERE bookingid = ?", [world.bookings.kishorUtsav]);
  await link.click();
  await saw(page, "⚠️ User haven't paid yet");
  await db("UPDATE utsav_booking SET status = 'confirmed' WHERE bookingid = ?", [world.bookings.kishorUtsav]);
  await link.click();
  await saw(page, `${kishor.cardno} checked in successfully`);
  expect(await booking(db, world.bookings.kishorUtsav)).toBe('checkedin');
});

test('after a manual check-in the report shows the person as checked in', async ({ staff, world }) => {
  test.fail(true, 'known: the check-in report goes back to "no" right after a manual check-in.');
  const page = await staff('utsavAdmin', report(3, 'confirmed'));
  await row(page, world.people.kishor.name).getByRole('link', { name: 'Manual Checkin' }).click();
  await saw(page, 'checked in successfully');
  await expect(row(page, world.people.kishor.name)).toContainText('Checked In', { timeout: 3000 });
});

test('an empty report says so, and the read-only role cannot check anyone in', async ({ staff, world }) => {
  const page = await staff('utsavAdminReadOnly', report(3, 'confirmed'));
  await expect(row(page, world.people.kishor.name)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Manual Checkin' })).toHaveCount(0);
  await page.goto(page.url().replace('utsavid=3', 'utsavid=2'));
  await expect(page.getByText('No bookings available.')).toBeVisible();
});

test('the check-in report names its Utsav', async ({ staff, world }) => {
  test.fail(true, 'known: the check-in report heading says "For" with no Utsav name.');
  const page = await staff('utsavAdmin', report(3, 'checkedin'));
  await expect(row(page, world.people.chirag.name)).toBeVisible();
  await expect(page.locator('#utsavName')).toHaveText(`For ${world.events.utsavNow.name}`, { timeout: 2000 });
});
