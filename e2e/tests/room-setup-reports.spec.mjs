// The reports room staff and housekeeping run the day from: occupancy, guest counts and late check-out fees.
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);
const shown = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');

async function sheet(page, name = 'Download Excel') {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
  const book = XLSX.readFile(await file.path());
  return { name: file.suggestedFilename(), rows: XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]) };
}

let added = 0;
const stay = (db, world, who, roomno, from, to, status, { roomtype = 'nac' } = {}) =>
  db(
    'INSERT INTO room_booking (bookingid, cardno, roomno, checkin, checkout, nights, roomtype, gender, status, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
    [`rep-${++added}`, world.people[who].cardno, roomno, day(world, from), day(world, to), to - from, roomtype, world.people[who].gender, status, 'USER']
  );

// ---- Occupancy ----

const occupancy = (staff, role = 'roomAdmin') => staff(role, '/admin/room/occupancyReport.html');
const lines = (page) => page.locator('#occupancyTable tbody tr:visible');
const line = (page, text) => page.locator('#occupancyTable tbody tr').filter({ hasText: text });
const stats = async (page) => Promise.all(['#statTotalOccupants', '#statRoomsOccupied', '#statCleanings'].map((id) => page.locator(id).innerText()));

async function busyDay(db, world) {
  await stay(db, world, 'tricky', '21B', 0, 2, 'pending checkin');
  await stay(db, world, 'dev', '52A', -1, 2, 'checkedin', { roomtype: 'ac' });
  await stay(db, world, 'kishor', '52B', 0, 1, 'pending checkin', { roomtype: 'ac' });
  await stay(db, world, 'sam', '50A', -2, 0, 'checkedout');
  await stay(db, world, 'nitin', '22A', -3, 0, 'checkedout');
  await stay(db, world, 'chirag', '22B', 0, 1, 'pending checkin');
}

test('housekeeping see who is in today, which rooms to clean and which are needed again tonight', async ({ staff, world, db }) => {
  await busyDay(db, world);
  const page = await occupancy(staff, 'housekeepingAdmin');
  await expect(lines(page)).toHaveCount(8);
  await expect.poll(() => stats(page)).toEqual(['5', '4', '3']);
  await expect(line(page, '21A')).toContainText('TURNOVER (PENDING)');
  await expect(line(page, '22A')).toContainText('TURNOVER (VACANT)');
  await expect(line(page, '50A')).toContainText('CLEAN (VACANT)');
  await expect(line(page, '19A')).toContainText('ARRIVING');
  await expect(line(page, '52A')).toContainText('AC Room');
  await expect(line(page, '21B')).toContainText(world.people.tricky.name);
  await expect(page.locator('#occupancyTable b')).toHaveCount(0);

  await page.getByText('Rooms Occupied').click();
  await expect(page.getByText('Room 19 (ARRIVING TODAY)')).toBeVisible();
  await expect(page.getByText('Room 52 (PARTIAL ARRIVAL (STAYING + ARRIVING))')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByText('Check-outs / Cleaning').click();
  await expect(page.getByText('Room 21 (TURNOVER - PENDING)')).toBeVisible();
  await expect(page.getByText('Room 22 (TURNOVER - VACANT (HIGH PRIORITY) 🚨)')).toBeVisible();
  await expect(page.getByText('Room 50 (CLEAN - VACANT)')).toBeVisible();
  await page.getByRole('button', { name: '×' }).click();
  await expect(page.getByText('Room 50 (CLEAN - VACANT)')).toBeHidden();

  const file = await sheet(page);
  expect(file.name).toBe('occupancyReport.xlsx');
  expect(file.rows.map((r) => r.RoomNo)).toEqual(['19A', '21A', '21B', '22A', '22B', '50A', '52A', '52B']);
  expect(file.rows.find((r) => r.RoomNo === '19A')).toMatchObject({
    Name: world.people.hetal.name, RoomType: 'nac', Checkin: shown(world.today), Checkout: shown(day(world, 3)), Nights: 3, BookedBy: 'Self'
  });
});

test('the occupancy report narrows by room type, status and search, and moves between days', async ({ staff, world, db }) => {
  await stay(db, world, 'dev', '52A', -1, 2, 'checkedin', { roomtype: 'ac' });
  const page = await occupancy(staff);
  await expect(lines(page)).toHaveCount(3);
  await page.getByLabel('Type:').selectOption('ac');
  await expect(lines(page)).toHaveCount(1);
  expect((await sheet(page)).rows.map((r) => r.RoomNo)).toEqual(['52A']);
  await page.getByLabel('Type:').selectOption('nac');
  await expect(lines(page)).toHaveCount(2);
  await page.getByLabel('Type:').selectOption('all');
  await page.getByLabel('Status:').selectOption('checkin');
  await expect(lines(page)).toContainText([world.people.hetal.name]);
  await page.getByLabel('Status:').selectOption('checkout');
  await expect(lines(page)).toContainText([world.people.vikram.name]);
  await page.getByLabel('Status:').selectOption('staying');
  await expect(lines(page)).toHaveCount(2);
  await page.getByLabel('Status:').selectOption('all');
  await page.getByPlaceholder('Search...').fill('vikram');
  await expect(lines(page)).toHaveCount(1);

  // The search stays in force on another day.
  await page.getByLabel('Report Date:').fill(day(world, -1));
  await expect(lines(page)).toContainText([world.people.vikram.name]);
  await expect(lines(page)).toHaveCount(1);
  await page.getByPlaceholder('Search...').fill('');
  await page.getByLabel('Report Date:').fill(day(world, 1));
  await expect.poll(() => stats(page)).toEqual(['2', '2', '0']);
  await expect(lines(page)).toHaveCount(2);
  await page.getByLabel('Report Date:').fill('');
  await expect(page.getByLabel('Report Date:')).toHaveValue(day(world, 1));
  await page.getByLabel('Report Date:').fill(day(world, 45));
  await expect(page.getByText('No occupants found matching the filter.')).toBeVisible();
  await page.getByText('Rooms Occupied').click();
  await expect(page.getByText('No rooms occupied')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByText('Check-outs / Cleaning').click();
  await expect(page.getByText('No rooms checking out today.')).toBeVisible();
});

test('a failed occupancy load never leaves another day’s guests on screen', async ({ staff, stack, world, api }) => {
  const page = await occupancy(staff);
  await expect(lines(page)).toHaveCount(2);
  await stack.control('POST /network', { mode: 'down', match: '/occupancyReport' });
  await page.getByLabel('Report Date:').fill(day(world, 1));
  await saw(page, /error occurred while fetching occupancy/i);
  await expect(page.getByText('Error loading occupancy report.')).toBeVisible();
  await expect.poll(() => stats(page)).toEqual(['-', '-', '-']);
  await expect(page.getByRole('button', { name: 'Download Excel' })).toHaveCount(0);
  await page.getByLabel('Status:').selectOption('checkin');
  await expect(page.getByText('Error loading occupancy report.')).toBeVisible();
  await stack.control('POST /network', { mode: 'up' });
  expect((await api('GET', '/admin/stay/occupancyReport', undefined, 'electricalAdmin')).status).toBe(401);
  expect((await api('GET', '/admin/stay/occupancyReport?date=tomorrow', undefined, 'roomAdmin')).status).toBe(400);
});

// ---- Daily guest count and its two detail lists ----

const counts = (staff) => staff('roomAdmin', '/admin/room/dailyGuestCountReport.html');
const countRow = (page, date) => page.locator('#reportTableBody tr').filter({ hasText: date });
const cells = async (page, date) => (await countRow(page, date).locator('td').allInnerTexts()).slice(2).map((t) => Number(t));

test('the daily count shows guests and free beds for the week and opens the people and rooms behind them', async ({ staff, world }) => {
  const page = await counts(staff);
  await expect(page.locator('#reportTableBody tr')).toHaveCount(8);
  // AC guests, non-AC guests, all guests, free AC beds, free non-AC beds, all free beds.
  expect(await cells(page, shown(world.today))).toEqual([0, 1, 1, 6, 17, 23]);
  expect(await cells(page, shown(day(world, 3)))).toEqual([0, 0, 0, 6, 18, 24]);
  expect(await cells(page, shown(day(world, 5)))).toEqual([0, 1, 1, 6, 17, 23]);
  const file = await sheet(page);
  expect(file.rows).toHaveLength(8);
  expect(file.rows[0]).toEqual({ date: world.today, ac: 0, nac: 1, ac_available: 6, nac_available: 17 });

  await countRow(page, shown(world.today)).getByRole('link').nth(1).click();
  await page.waitForURL('**/guestDetailReport.html**');
  await expect(page.locator('#reportTableBody tr')).toContainText([world.people.hetal.name]);
  const guests = await sheet(page);
  expect(guests.rows).toHaveLength(1);
  expect(guests.rows[0]).toMatchObject({
    Date: shown(world.today), 'Card No': world.people.hetal.cardno, Name: world.people.hetal.name,
    'Room No': '19A', 'Check-in': shown(world.today), 'Check-out': shown(day(world, 3))
  });
  expect(String(guests.rows[0].Mobile)).toBe(world.people.hetal.phone);

  await page.goBack();
  await countRow(page, shown(world.today)).getByRole('link').nth(3).click();
  await page.waitForURL('**/roomDetailReport.html**');
  await expect(page.getByText('Available Room Detail Report')).toBeVisible();
  await expect(page.locator('#reportTableBody tr td:nth-child(2)')).toHaveText(['39A', '40A', '51A', '51B', '52A', '52B']);
});

test('a new date range replaces the week', async ({ staff, world }) => {
  const page = await counts(staff);
  await page.getByLabel('Start Date:').fill(day(world, 8));
  await page.getByLabel('End Date:').fill(day(world, 9));
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('#reportTableBody tr')).toHaveCount(2);
  expect(await cells(page, shown(day(world, 8)))).toEqual([0, 1, 1, 6, 17, 23]);
});

test('the count and detail pages show no made-up rows when there is nothing to show or the server fails', async ({ staff, stack, world }) => {
  const page = await counts(staff);
  await expect(page.locator('#reportTableBody tr')).toHaveCount(8);
  const rows = page.locator('#reportTableBody tr');
  const at = (file) => new URL(file, page.url()).href;
  const load = async (file, path) => {
    const answered = path && page.waitForResponse((r) => r.url().includes(path));
    await page.goto(at(file));
    await answered;
    await expect(rows).toHaveCount(0);
  };
  await load(`guestDetailReport.html?date=${world.today}&roomtype=ac`, '/guestsByDateAndRoomtype');
  await load('guestDetailReport.html');
  await stack.control('POST /network', { mode: 'down', match: '(daywise_report|guestsByDate|available_rooms_for_day)' });
  for (const file of ['dailyGuestCountReport.html', `guestDetailReport.html?date=${world.today}&roomtype=nac`, `roomDetailReport.html?date=${world.today}&roomtype=nac`]) {
    await load(file);
  }
});

test('an expired sign-in gets no figures from the count and detail pages', async ({ staff, stack, world }) => {
  const page = await staff('roomAdmin', null, { token: 'expired' });
  for (const [file, path] of [['dailyGuestCountReport', '/daywise_report'], ['guestDetailReport', '/guestsByDateAndRoomtype'], ['roomDetailReport', '/available_rooms_for_day']]) {
    const answered = page.waitForResponse((r) => r.url().includes(path));
    await page.goto(`${stack.panel}/admin/room/${file}.html?date=${world.today}&roomtype=nac`);
    expect((await answered).status()).toBe(401);
    await expect(page.locator('#reportTableBody tr')).toHaveCount(0);
  }
});

for (const [name, address] of [
  ['daily guest count', () => '/admin/room/dailyGuestCountReport.html'],
  ['guest detail list', (world) => `/admin/room/guestDetailReport.html?date=${world.today}&roomtype=ac`],
  ['free room list', () => '/admin/room/roomDetailReport.html']
]) {
  test(`the ${name} tells staff why it is empty`, async ({ staff, stack, world }) => {
    test.fail(true, 'known: the message box on this report stays hidden, so staff never see "none found" or the error');
    if (name === 'daily guest count') await stack.control('POST /network', { mode: 'down', match: '/daywise_report' });
    const page = await staff('roomAdmin', address(world));
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#alert')).toBeVisible({ timeout: 2000 });
  });
}

test('an end date before the start date does not leave the old figures on screen', async ({ staff, world }) => {
  test.fail(true, 'known: with the dates the wrong way round the daily count keeps showing the previous week under "No bookings found"');
  const page = await counts(staff);
  await expect(page.locator('#reportTableBody tr')).toHaveCount(8);
  await page.getByLabel('Start Date:').fill(day(world, 9));
  await page.getByLabel('End Date:').fill(day(world, 8));
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('#alert')).toContainText('No bookings found');
  await expect(page.locator('#reportTableBody tr')).toHaveCount(0, { timeout: 2000 });
});

// ---- Late check-out fees ----

/** Moves the Research Centre's clock, then signs in again so the sign-in is not already out of date. */
async function at(stack, time) {
  await stack.control('POST /clock', { at: time });
  for (const role of Object.keys(stack.tokens)) delete stack.tokens[role];
}
async function fees(staff) {
  const page = await staff('roomAdmin', '/admin/room/lateCheckOutFeeReport.html');
  await expect(page.getByText('No records found')).toBeVisible();
  return page;
}
const feeRows = (page) => page.locator('#reportTableBody tr:visible');
const feeRow = (page, text) => page.locator('#reportTableBody tr').filter({ hasText: text });
const feeList = (page, name) => page.getByLabel('Payment Type:').selectOption({ label: name });
const lateFees = (db) =>
  db("SELECT cardno, amount, status FROM transactions WHERE description LIKE 'Late checkout fee%' ORDER BY amount");

test('staff check out a late guest, waive the fee, bring it back and see it paid', async ({ staff, stack, world, db, sent }) => {
  const { vikram } = world.people;
  await at(stack, '13:00');
  const page = await fees(staff);
  await feeList(page, 'Overdue Check-outs (Not Checked Out)');
  await expect(feeRows(page)).toContainText(['₹350 (Est.)']);
  page.answer = false;
  await page.getByRole('button', { name: 'Check Out' }).click();
  expect(page.dialogs.at(-1)).toContain('check out Room booking');
  expect(await lateFees(db)).toEqual([]);
  await page.getByRole('button', { name: 'Check Out' }).click();
  await saw(page, 'Successfully checked out');
  await expect(page.getByText('No records found')).toBeVisible();
  expect(await lateFees(db)).toEqual([{ cardno: vikram.cardno, amount: 350, status: 'cash pending' }]);
  expect((await db('SELECT status FROM room_booking WHERE bookingid = ?', [world.bookings.vikramStay]))[0].status).toBe('checkedout');

  await feeList(page, 'Payment Pending');
  await expect(feeRow(page, vikram.name)).toContainText('₹350');
  await expect(feeRow(page, vikram.name)).toContainText(world.bookings.vikramStay);
  await expect(feeRow(page, vikram.name)).toContainText(/21A.*nac.*2/s);
  page.answer = false;
  await page.getByRole('button', { name: 'Revoke' }).click();
  expect((await lateFees(db))[0].status).toBe('cash pending');
  const before = (await sent()).whatsapp.length;
  await page.getByRole('button', { name: 'Revoke' }).click();
  await saw(page, 'Transaction updated successfully');
  await expect(page.getByText('No records found')).toBeVisible();
  expect((await lateFees(db))[0].status).toBe('admin cancelled');
  await expect.poll(async () => (await sent()).whatsapp.length, { message: 'the member is told the fee is waived' }).toBeGreaterThan(before);

  await feeList(page, 'Fees Revoked');
  await expect(feeRow(page, vikram.name)).toContainText('₹350');
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('No records found')).toBeVisible();
  expect((await lateFees(db))[0].status).toBe('cash pending');

  await db("UPDATE transactions SET status = 'completed' WHERE description LIKE 'Late checkout fee%'");
  await feeList(page, 'Payment Done');
  await expect(feeRow(page, vikram.name)).toContainText('₹350');
  await expect(feeRows(page).getByRole('button')).toHaveCount(0);
});

test('after 3 PM the full night is charged, AC at the AC price, and search finds one guest', async ({ staff, stack, world, db }) => {
  await stay(db, world, 'dev', '52A', -1, 0, 'checkedin', { roomtype: 'ac' });
  await at(stack, '16:00');
  const page = await fees(staff);
  await feeList(page, 'Overdue Check-outs (Not Checked Out)');
  await expect(feeRow(page, world.people.vikram.name)).toContainText('₹700 (Est.)');
  await expect(feeRow(page, world.people.dev.name)).toContainText('₹1100 (Est.)');
  for (const person of [world.people.vikram, world.people.dev]) {
    page.dialogs.length = 0;
    await feeRow(page, person.name).getByRole('button', { name: 'Check Out' }).click();
    await saw(page, 'Successfully checked out');
    await expect(feeRow(page, person.name)).toHaveCount(0);
  }
  expect((await lateFees(db)).map((f) => f.amount)).toEqual([700, 1100]);
  await feeList(page, 'Payment Pending');
  await expect(feeRows(page)).toHaveCount(2);
  await page.getByPlaceholder('Search...').fill(world.people.dev.name);
  await expect(feeRows(page)).toHaveCount(1);
  await expect(feeRows(page)).toContainText(['₹1100']);
});

test('nobody is late before 11 AM, and days-old room and flat stays are checked out without a fee', async ({ staff, stack, world, db }) => {
  await stay(db, world, 'dev', '22B', -4, -2, 'checkedin');
  await db("UPDATE flat_booking SET status = 'checkedin', checkin = ?, checkout = ?, nights = 2 WHERE bookingid = ?", [day(world, -3), day(world, -1), world.bookings.vikramFlat]);
  await at(stack, '09:00');
  const page = await fees(staff);
  await feeList(page, 'Overdue Check-outs (Not Checked Out)');
  await expect(feeRows(page)).toHaveCount(2);
  await expect(feeRow(page, world.people.dev.name)).toContainText('2d overdue');
  await expect(feeRow(page, 'Flat 101')).toContainText('1d overdue');
  await feeRow(page, 'Flat 101').getByRole('button', { name: 'Check Out' }).click();
  await saw(page, 'Successfully checked out');
  expect(page.dialogs[0]).toContain('check out Flat booking');
  await feeRow(page, world.people.dev.name).getByRole('button', { name: 'Check Out' }).click();
  await expect(page.getByText('No records found')).toBeVisible();
  expect((await db('SELECT status FROM flat_booking WHERE bookingid = ?', [world.bookings.vikramFlat]))[0].status).toBe('checkedout');
  expect(await lateFees(db)).toEqual([]);
});

test('a colleague who already checked the guest out, and a server that is down, are reported', async ({ staff, stack, db, world, api }) => {
  await at(stack, '13:00');
  const page = await fees(staff);
  await feeList(page, 'Overdue Check-outs (Not Checked Out)');
  const button = page.getByRole('button', { name: 'Check Out' });
  await button.waitFor();
  await db("UPDATE room_booking SET status = 'checkedout' WHERE bookingid = ?", [world.bookings.vikramStay]);
  await button.click();
  await saw(page, /not found/i);
  await expect(button).toBeEnabled();

  await stack.control('POST /network', { mode: 'down', match: '/checkout/' });
  page.dialogs.length = 0;
  await button.click();
  await saw(page, /error occurred during check out/);
  await expect(button).toBeEnabled();

  await db("INSERT INTO transactions (cardno, bookingid, category, amount, discount, description, status, updatedBy, createdAt, updatedAt) VALUES (?, 'x', 'room', 350, 0, 'Late checkout fee for booking x', 'cash pending', 'admin', NOW(), NOW())", [world.people.dev.cardno]);
  await stack.control('POST /network', { mode: 'down', match: '/late-checkout-fees/revoke' });
  await feeList(page, 'Payment Pending');
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Revoke' }).click();
  await saw(page, /error occurred/i);
  expect((await lateFees(db))[0].status).toBe('cash pending');

  await stack.control('POST /network', { mode: 'down', match: '/late-checkout-fees' });
  page.dialogs.length = 0;
  await feeList(page, 'Payment Done');
  await saw(page, 'Error loading report');
  await stack.control('POST /network', { mode: 'up' });
  expect((await api('PUT', '/admin/stay/late-checkout-fees/revoke', { transactionId: 999999, status: 'admin cancelled' }, 'roomAdmin')).status).toBe(404);
  expect((await api('PUT', '/admin/stay/late-checkout-fees/revoke', { transactionId: 1, status: 'admin cancelled' }, 'housekeepingAdmin')).status).toBe(401);
});

test('an expired sign-in shows the reason on the late fee report', async ({ staff }) => {
  const page = await staff('roomAdmin', '/admin/room/lateCheckOutFeeReport.html', { token: 'expired' });
  await saw(page, /Unauthorized|Failed to load/);
});

test('switching lists while the first is still loading shows the chosen list', async ({ staff, stack }) => {
  test.fail(true, 'known: a slow earlier list can land after the chosen one and replace it on the late fee report');
  await at(stack, '13:00');
  await stack.control('POST /network', { mode: 'slow', match: 'payment_pending', ms: 1500 });
  const page = await staff('roomAdmin', '/admin/room/lateCheckOutFeeReport.html');
  const slow = page.waitForResponse((r) => r.url().includes('payment_pending'));
  await feeList(page, 'Overdue Check-outs (Not Checked Out)');
  await expect(page.getByRole('button', { name: 'Check Out' })).toBeVisible();
  await (await slow).finished();
  await expect(page.getByRole('button', { name: 'Check Out' })).toBeVisible({ timeout: 2000 });
});
