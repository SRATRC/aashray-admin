// Adhyayan attendance (card tap, phone camera, the queue kept while offline, the report) and the feedback page.
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const ADMIN = '/admin/adhyayan';
const TAP = (world, session = 2) => `${ADMIN}/adhyayanAttendanceScanTap.html?shibir_id=${world.events.adhyayanNow.id}&session=${session}`;
const CAMERA = (world, session = 2) => `${ADMIN}/adhyayanAttendanceScanMob.html?shibir_id=${world.events.adhyayanNow.id}&session=${session}`;
const marks = (db, world) => db('SELECT cardno, session_number s, createdAt FROM shibir_attendance_records WHERE shibir_id = ? ORDER BY cardno, session_number', [world.events.adhyayanNow.id]);
const queued = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]').map((x) => x.cardno), key);
const TAP_QUEUE = 'adhyayan_attendance_offline_queue';
const CAMERA_QUEUE = 'adhyayan_attendance_mob_offline_queue';
const EXTRA = 'e2e00000-0000-4000-8000-0000000008';

/** A confirmed member of the Adhyayan running now, with an attendance entry. */
async function attends(db, world, who, n) {
  const values = [`${EXTRA}0${n}`, world.people[who].cardno, world.events.adhyayanNow.id];
  await db("INSERT INTO shibir_booking_db (bookingid, cardno, shibir_id, status, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'confirmed', 'USER', NOW(), NOW())", values);
  await db("INSERT INTO shibir_attendance_db (bookingid, cardno, shibir_id, days, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, 0, 'admin', NOW(), NOW())", values);
}
/** Some computers have a built-in code reader that cannot read the drawn picture, so the page's own reader is used. */
const ownReader = (context) => context.addInitScript(() => delete window.BarcodeDetector);
/** A card reader types the number and presses Enter. */
async function tap(page, cardno) {
  const box = page.locator('#cardno');
  await expect(box).toBeVisible();
  await expect(box).toHaveValue('');
  await box.pressSequentially(cardno);
  await box.press('Enter');
}

test('tapping cards marks the session once and names who is not booked', async ({ staff, world, db }) => {
  await attends(db, world, 'tricky', 1);
  const page = await staff('adhyayanAdmin', TAP(world));
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Session 2');
  const said = page.locator('#alert');

  await tap(page, `cardnumber=${world.people.chirag.cardno}`);
  await expect(said).toHaveText('Attendance marked for Chirag Lodha');
  await tap(page, world.people.tricky.cardno);
  await expect(said).toHaveText(`Attendance marked for ${world.people.tricky.name}`);
  await tap(page, world.people.chirag.cardno);
  await expect(said).toHaveText('Attendance already marked for session 2');
  await tap(page, world.people.asha.cardno);
  await expect(said).toHaveText('Attendance record not found');

  expect((await marks(db, world)).map((m) => [m.cardno, m.s])).toEqual([[world.people.chirag.cardno, 2], [world.people.tricky.cardno, 2]]);
  expect(await db('SELECT session_2_attendance a, session_1_attendance b FROM shibir_attendance_db WHERE bookingid = ?', [world.bookings.chiragAdhyayan])).toMatchObject([{ a: 1 }]);
});

test('a session that does not exist is refused at the door', async ({ staff, world, db }) => {
  const page = await staff('adhyayanAdminReadOnly', TAP(world, 8));
  await tap(page, world.people.chirag.cardno);
  await expect(page.locator('#alert')).toHaveText('Session 8 not found for this Shibir');
  expect(await marks(db, world)).toEqual([]);
});

test('taps made offline wait on the device and are sent with the time of the tap', async ({ staff, world, stack, context, db }) => {
  const page = await staff('adhyayanAdmin', TAP(world));
  await expect(page.getByText('0 Pending Scans')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Offline Mode')).toBeVisible();
  const tappedAt = Date.now();
  await tap(page, world.people.chirag.cardno);
  await expect(page.locator('#alert')).toContainText('Saved Offline');
  await expect(page.getByText('1 Pending Scan')).toBeVisible();
  await tap(page, world.people.chirag.cardno);
  await expect(page.locator('#alert')).toContainText('already scanned offline');
  expect(await queued(page, TAP_QUEUE)).toEqual([world.people.chirag.cardno]);

  await stack.control('POST /clock', { hours: 3 });
  await context.setOffline(false);
  await expect(page.locator('#alert')).toContainText('Marked 1 offline attendance records');
  await expect(page.getByText('0 Pending Scans')).toBeVisible();
  const [mark] = await marks(db, world);
  expect(mark.s).toBe(2);
  expect(Math.abs(Date.parse(mark.createdAt) - tappedAt)).toBeLessThan(60_000);
});

test('when the server cannot be reached the tap is queued, and Sync Now sends it later', async ({ staff, world, stack, db }) => {
  const page = await staff('adhyayanAdmin', TAP(world));
  await stack.control('POST /network', { mode: 'down', match: '/adhyayan/attendance/' });
  await tap(page, world.people.chirag.cardno);
  await expect(page.locator('#alert')).toContainText('Saved Offline');
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.getByText('1 Pending Scan')).toBeVisible();
  expect(await marks(db, world)).toEqual([]);

  await stack.control('POST /network', { mode: 'up' });
  await page.reload();
  await expect(page.locator('#alert')).toContainText('Marked 1 offline');
  expect(await marks(db, world)).toHaveLength(1);
});

test('the tap page is ready again after queued taps are all refused', async ({ staff, world, context }) => {
  test.fail(true, 'known: the card box stays hidden behind "Syncing..." until the page is reloaded');
  const page = await staff('adhyayanAdmin', TAP(world));
  await context.setOffline(true);
  await tap(page, world.people.asha.cardno);
  await expect(page.getByText('1 Pending Scan')).toBeVisible();
  await expect(page.locator('#cardno')).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('0 Pending Scans')).toBeVisible();
  await expect(page.locator('#cardno')).toBeVisible({ timeout: 2500 });
});

test('taps kept offline survive a sign-in that has expired', async ({ staff, world, context }) => {
  test.fail(true, 'known: queued scans are thrown away when the server says the sign-in expired');
  const page = await staff('adhyayanAdmin', TAP(world));
  await context.setOffline(true);
  await tap(page, world.people.chirag.cardno);
  await expect(page.getByText('1 Pending Scan')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('token', 'expired'));
  const answered = page.waitForResponse((r) => r.url().includes('/attendance/') && r.request().method() === 'POST');
  await context.setOffline(false);
  await answered;
  // Give the page a moment to drop the scan, which is what it does today.
  await expect.poll(() => queued(page, TAP_QUEUE), { timeout: 1500 }).toEqual([]).catch(() => {});
  expect(await queued(page, TAP_QUEUE)).toEqual([world.people.chirag.cardno]);
});

test('the phone camera marks a member, says when already marked, and refuses a stranger', async ({ staff, world, camera, context, db }) => {
  await ownReader(context);
  const page = await staff('adhyayanAdminReadOnly', CAMERA(world, 3));
  await expect(page.getByRole('heading', { name: /Session 3/ })).toBeVisible();
  const said = page.locator('#qr-status');
  await expect(page.locator('#reader video')).toBeVisible();
  await camera(page, world.people.chirag.cardno);
  await expect(said).toHaveText('✔ Attendance marked for Chirag Lodha');
  await expect(said).toHaveText('⚠ Attendance already marked for session 3', { timeout: 5000 });
  await camera(page, world.people.asha.cardno);
  await expect(said).toHaveText('✖ Attendance record not found', { timeout: 5000 });
  expect((await marks(db, world)).map((m) => [m.cardno, m.s])).toEqual([[world.people.chirag.cardno, 3]]);
});

test('camera scans made offline are queued once and sent when back online', async ({ staff, world, camera, context, db }) => {
  await ownReader(context);
  const page = await staff('adhyayanAdmin', CAMERA(world));
  await expect(page.locator('#reader video')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Offline Mode')).toBeVisible();
  await camera(page, `cardnumber=${world.people.chirag.cardno}`);
  const said = page.locator('#qr-status');
  await expect(said).toContainText('Saved Offline');
  await expect(said).toContainText('Already Queued', { timeout: 5000 });
  await camera(page, null);
  await expect(page.getByText('1 Pending Scan')).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('0 Pending Scans')).toBeVisible();
  expect((await marks(db, world)).map((m) => [m.cardno, m.s])).toEqual([[world.people.chirag.cardno, 2]]);
});

test('a camera scan the server never got is queued for Sync Now, and a refused one leaves the queue', async ({ staff, world, camera, context, stack, db }) => {
  await ownReader(context);
  const page = await staff('adhyayanAdmin', CAMERA(world));
  await expect(page.locator('#reader video')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/adhyayan/attendance/' });
  for (const [who, n] of [['chirag', 1], ['asha', 2]]) {
    await camera(page, world.people[who].cardno);
    await expect(page.getByText(`${n} Pending Scan`)).toBeVisible({ timeout: 5000 });
  }
  await camera(page, null);
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.getByRole('button', { name: 'Sync Now' })).toBeEnabled();
  expect(await queued(page, CAMERA_QUEUE)).toHaveLength(2);
  await stack.control('POST /network', { mode: 'up' });
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.getByText('0 Pending Scans')).toBeVisible();
  expect((await marks(db, world)).map((m) => m.cardno)).toEqual([world.people.chirag.cardno]);
});

// ---- Attendance report ----

async function report(staff, world, db, role = 'adhyayanAdmin') {
  await attends(db, world, 'tricky', 1);
  await attends(db, world, 'asha', 2);
  const page = await staff(role, `${ADMIN}/adhyayanReport.html?location=Research%20Centre`);
  await page.locator('tbody tr:not(.detail-row)', { hasText: world.events.adhyayanNow.name }).getByText('▶').click();
  await page.getByRole('link', { name: /Attendance Report/ }).filter({ visible: true }).click();
  await expect(page.locator('#tableBody tr')).toHaveCount(3);
  return page;
}
const line = (page, name) => page.locator('#tableBody tr', { hasText: name });
const cell = (page, name, session) => line(page, name).locator('td').nth(7 + session);

test('staff correct one mark, then mark the searched people present and absent together', async ({ staff, world, db }) => {
  const page = await report(staff, world, db);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Attendance Report for "${world.events.adhyayanNow.name}"`);
  await expect(line(page, 'O\'Neil')).toContainText(world.people.tricky.name);

  await cell(page, 'Asha Mehta', 1).getByText('✏️').click();
  await expect(cell(page, 'Asha Mehta', 1)).toContainText('Yes');
  await expect(page.getByText('Attendance marked successfully')).toBeVisible();
  expect((await marks(db, world)).map((m) => [m.cardno, m.s])).toEqual([[world.people.asha.cardno, 1]]);
  await cell(page, 'Asha Mehta', 1).getByText('✏️').click();
  await expect(cell(page, 'Asha Mehta', 1)).toContainText('No');
  expect(await marks(db, world)).toEqual([]);

  const present = page.getByRole('button', { name: 'Mark Selected Present' });
  await expect(present).toBeDisabled();
  await line(page, 'Asha Mehta').getByRole('checkbox').check();
  await page.getByPlaceholder('Search...').fill('chirag');
  await expect(page.getByText('0 selected'), 'a hidden person is not left ticked').toBeVisible();
  await page.locator('#selectAllCheckbox').check();
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.getByPlaceholder('Search...').fill('');
  await line(page, 'O\'Neil').getByRole('checkbox').check();
  await expect(page.getByText('2 selected')).toBeVisible();
  await present.click();
  await expect(page.getByText('Please select a session from the dropdown')).toBeVisible();

  await page.locator('#bulkSessionSelect').selectOption('3');
  page.answer = false;
  await present.click();
  expect(await marks(db, world)).toEqual([]);
  await present.click();
  await expect(page.getByText('Successfully updated attendance for 2 participants')).toBeVisible();
  await expect(cell(page, 'Chirag Lodha', 3)).toContainText('Yes');
  await expect(cell(page, 'Asha Mehta', 3)).toContainText('No');
  await expect(page.getByText('0 selected')).toBeVisible();
  expect((await marks(db, world)).map((m) => m.cardno)).toEqual([world.people.chirag.cardno, world.people.tricky.cardno]);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  const book = XLSX.read(fs.readFileSync(await download.path()));
  const rows = XLSX.utils.sheet_to_json(book.Sheets.Attendance, { header: 1 });
  expect(rows[1].slice(-3)).toEqual(['Session 1', 'Session 2', 'Session 3']);
  expect(rows.slice(2).map((r) => [r[2], r.at(-1)])).toEqual([['Asha Mehta', 'No'], ['Chirag Lodha', 'Yes'], [world.people.tricky.name, 'Yes']]);

  await line(page, 'Chirag').getByRole('checkbox').check();
  await line(page, 'Chirag').getByRole('checkbox').uncheck();
  await page.locator('#selectAllCheckbox').check();
  await page.getByRole('button', { name: 'Mark Selected Absent' }).click();
  await expect(cell(page, 'Chirag Lodha', 3)).toContainText('No');
  expect(await marks(db, world)).toEqual([]);
});

test('failed corrections are said out loud and the screen keeps the old value', async ({ staff, world, stack, db }) => {
  const page = await report(staff, world, db);
  const pencil = cell(page, 'Asha Mehta', 1).getByText('✏️');
  await page.locator('#bulkSessionSelect').selectOption('1');
  await line(page, 'Asha Mehta').getByRole('checkbox').check();
  const good = await page.evaluate(() => sessionStorage.getItem('token'));
  await page.evaluate(() => sessionStorage.setItem('token', 'expired'));
  await pencil.click();
  await expect(page.getByText('Unauthorized')).toHaveCount(1);
  await page.getByRole('button', { name: 'Mark Selected Present' }).click();
  await expect(page.getByText('Unauthorized')).toHaveCount(2);
  await page.evaluate((t) => sessionStorage.setItem('token', t), good);
  await stack.control('POST /network', { mode: 'down', match: '/attendance/(toggle|bulk)' });
  await pencil.click();
  await expect(page.getByText('Something went wrong')).toBeVisible();
  await page.getByRole('button', { name: 'Mark Selected Present' }).click();
  await expect(page.getByText('Failed to execute bulk action')).toBeVisible();
  await expect(cell(page, 'Asha Mehta', 1)).toContainText('No');
  expect(await marks(db, world)).toEqual([]);
});

test('an attendance report for an Adhyayan that is not there says so', async ({ staff }) => {
  const page = await staff('adhyayanAdmin', `${ADMIN}/adhyayanAttendanceReport.html?shibir_id=999`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Failed to load attendance report');
  await expect(page.getByText('Adhyayan not found')).toBeVisible();
});

// ---- Feedback ----

const FEEDBACK = (world) => `${ADMIN}/adhyayanFeedback.html?shibir_id=${world.events.adhyayanPast.id}`;
const feedback = (db, world, who, loved, minutesAgo = 0, card = world.people[who]?.cardno) =>
  db(`INSERT INTO adhyayan_feedback (shibir_id, cardno, swadhay_karta_rating, personal_interaction_rating, swadhay_karta_suggestions, raj_adhyayan_interest,
      loved_most, improvement_suggestions, food_rating, stay_rating, submitted_at, updatedBy, createdAt, updatedAt)
    VALUES (?, ?, 5, 4, 'Speak slower', 1, ?, 'More time', 3, 2, NOW() - INTERVAL ? MINUTE, 'USER', NOW(), NOW())`,
  [world.events.adhyayanPast.id, card, loved, minutesAgo]);

test('the feedback page lists every answer, newest first, with search and download', async ({ staff, world, db }) => {
  await feedback(db, world, 'sonal', 'The stories', 10);
  await feedback(db, world, 'hetal', 'The silence', 5);
  const page = await staff('adhyayanAdmin', FEEDBACK(world));
  const rows = page.locator('#feedbackTableBody tr');
  await expect(rows.locator('td:nth-child(3)')).toHaveText(['Hetal Desai', 'Sonal Bafna']);
  await expect(rows.first().locator('td')).toContainText(['1', world.people.hetal.cardno, 'Hetal Desai', world.people.hetal.phone, 'F', 'Mumbai', 'MUMUKSHU', world.events.adhyayanPast.name, '5', '4', 'Speak slower']);
  await page.getByPlaceholder('Search...').fill('stories');
  await expect(rows.first()).toBeHidden();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  const book = XLSX.read(fs.readFileSync(await download.path()));
  const file = XLSX.utils.sheet_to_json(book.Sheets.Feedback);
  expect(file).toHaveLength(2);
  expect(file[1]).toMatchObject({ issuedto: 'Sonal Bafna', swadhay_karta_rating: 5, personal_interaction_rating: 4, food_rating: 3, stay_rating: 2, loved_most: 'The stories', improvement_suggestions: 'More time' });
});

test('feedback pages say when there is nothing, or no Adhyayan was chosen', async ({ staff, world, stack }) => {
  const page = await staff('adhyayanAdmin', FEEDBACK(world));
  await expect(page.getByText('No feedback found')).toBeVisible();
  await page.getByRole('button', { name: 'Download Excel' }).click();
  await saw(page, 'No data available');
  await page.goto(`${stack.panel}${ADMIN}/adhyayanFeedback.html`);
  await saw(page, 'Shibir ID is required');
});

test('every response can be read when there are more than twenty', async ({ staff, world, db }) => {
  test.fail(true, 'known: only the 20 newest show and there is no next page');
  // One answer each: everyone in the world, and one more card to make twenty-one.
  await db("INSERT INTO card_db (cardno, issuedto, gender, mobno, status, res_status, updatedBy, createdAt, updatedAt) VALUES ('2000000001', 'One More', 'F', '5000000999', 'offprem', 'MUMUKSHU', 'admin', NOW(), NOW())");
  const cards = [...Object.values(world.people).map((p) => p.cardno), '2000000001'];
  for (const [i, card] of cards.entries()) await feedback(db, world, null, `Answer ${i}`, i, card);
  const page = await staff('adhyayanAdmin', FEEDBACK(world));
  await expect(page.locator('#feedbackTableBody tr').first()).toContainText('Answer 0');
  await expect(page.locator('#feedbackTableBody tr')).toHaveCount(cards.length, { timeout: 1000 });
});
