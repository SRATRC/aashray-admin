// The Room Booking Reports page: finding bookings, check-in and check-out, cancelling, status changes, bulk actions, Excel.
import XLSX from 'xlsx';
import fs from 'node:fs';
import { test, expect } from '../test.mjs';

const PAGE = '/admin/room/roomReports.html';
const day = (n) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

const rows = (page) => page.locator('#reportTableBody tr:visible');
const rowOf = (page, text) => rows(page).filter({ hasText: text });
/** Forgets earlier message boxes, so the next expectation waits for a new one. */
const fresh = (page) => ((page.dialogs.length = 0), page);
const act = (page, who, name) => rowOf(fresh(page), who).getByRole('link', { name, exact: true }).click();
const press = (page, name) => fresh(page).getByRole('button', { name }).click();
const said = (page, message) => expect.poll(() => page.dialogs.at(-1)).toMatch(message);
const answered = (page, path) => page.waitForResponse((r) => r.url().includes(path) && r.request().method() !== 'OPTIONS');

/** Fills the filter form and presses Submit. */
async function show(page, { type, statuses, from, to }) {
  if (type) await page.getByLabel('Report Type:').selectOption({ label: type });
  for (const box of await page.locator('input[name="status"]:checked').all()) await box.uncheck();
  for (const status of statuses) await page.getByLabel(status, { exact: true }).check();
  if (from !== undefined) await page.getByLabel('Start Date:').fill(day(from));
  if (to !== undefined) await page.getByLabel('End Date:').fill(day(to));
  const loaded = answered(page, '_report?');
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
  await loaded;
}

async function open(staff, filters) {
  const page = await staff('roomAdmin', PAGE);
  await expect(rows(page).first()).toBeVisible();
  if (filters) await show(page, filters);
  return page;
}

const one = async (db, sql, values) => (await db(sql, values))[0];
const statusOf = async (db, id, table = 'room_booking') => (await one(db, `SELECT status FROM ${table} WHERE bookingid = ?`, [id])).status;
const credit = async (db, cardno) => {
  const { credits } = await one(db, 'SELECT credits FROM card_db WHERE cardno = ?', [cardno]);
  return Number((typeof credits === 'string' ? JSON.parse(credits) : credits)?.room || 0);
};
// Leaving early cancels the booking and records the nights used as a new, checked-out one.
const leftEarly = async (db, id, cardno) => {
  expect(await statusOf(db, id)).toBe('admin cancelled');
  expect((await one(db, "SELECT COUNT(*) AS n FROM room_booking WHERE cardno = ? AND status = 'checkedout' AND checkout = ?", [cardno, day(0)])).n).toBe(1);
};
const payment = (db, id) => one(db, 'SELECT cardno, amount, status, description FROM transactions WHERE bookingid = ? ORDER BY createdAt DESC', [id]);

async function insert(db, { id, cardno, from, to, status, roomno = '19B', bookedBy = null, hold = null, meta = null, gender = 'F' }) {
  await db(
    `INSERT INTO room_booking (bookingid, cardno, bookedBy, roomno, checkin, checkout, nights, roomtype, gender, status, hold_reason, hold_reason_meta, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'nac', ?, ?, ?, ?, 'test', NOW(), NOW())`,
    [id, cardno, bookedBy, roomno, day(from), day(to), to - from, gender, status, hold, meta && JSON.stringify(meta)]
  );
  return id;
}

test("from the room menu, today's arrival is checked in and then leaves early with credit", async ({ staff, stack, world, db, sent }) => {
  const { hetal } = world.people;
  const id = world.bookings.hetalStay;
  await stack.control('POST /clock', { at: '09:00' });
  const page = await staff('roomAdmin', '/admin/room/index.html');
  await page.getByRole('link', { name: 'Room Booking Reports' }).click();
  await expect(page.getByLabel('Pending Check-in', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Start Date:')).toHaveValue(day(0));
  await expect(page.getByLabel('End Date:')).toHaveValue(day(1));
  await expect(rows(page)).toHaveCount(1);
  for (const text of [hetal.name, hetal.phone, '19A', 'pending checkin', 'completed', 'Self']) await expect(rows(page)).toContainText(text);

  await act(page, hetal.name, 'Check-in');
  await said(page, 'Successfully checked in');
  await expect(rows(page)).toHaveText('No bookings found for the selected date range and status filters.');
  expect(await statusOf(db, id)).toBe('checkedin');
  await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain(hetal.phone);

  await show(page, { statuses: ['Checked-in'] });
  await expect(rowOf(page, hetal.name).getByRole('link', { name: 'Cancel' })).toHaveCount(0);
  await act(page, hetal.name, 'Check-out');
  await said(page, 'Successfully checked out');
  await leftEarly(db, id, hetal.cardno);
  expect(await credit(db, hetal.cardno)).toBe(2100);
});

test('checking out on the planned day changes no money', async ({ staff, stack, world, db }) => {
  const { vikram } = world.people;
  await stack.control('POST /clock', { at: '09:00' });
  const page = await open(staff, { statuses: ['Checked-in'] });
  await act(page, vikram.name, 'Check-out');
  await said(page, 'Successfully checked out');
  expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedout');
  expect(await credit(db, vikram.cardno)).toBe(0);
});

test('check-in is refused when unpaid, too early, already done or the server is away', async ({ staff, stack, world, db, api }) => {
  const { hetal } = world.people;
  const id = world.bookings.hetalStay;
  await db("UPDATE transactions SET status = 'cash pending' WHERE bookingid = ?", [id]);
  const page = await open(staff);
  await act(page, hetal.name, 'Check-in');
  await said(page, 'Cannot check-in until payment is completed.');

  await db("UPDATE transactions SET status = 'completed' WHERE bookingid = ?", [id]);
  await stack.control('POST /network', { mode: 'down', match: '/stay/checkin' });
  await act(page, hetal.name, 'Check-in');
  await said(page, 'Failed to fetch');
  await stack.control('POST /network', { mode: 'up' });

  // A colleague got there first.
  expect((await api('PUT', `/admin/stay/checkin/${id}`, null, 'roomAdmin')).status).toBe(200);
  await act(page, hetal.name, 'Check-in');
  await said(page, 'Booking not found');

  await show(page, { type: 'Flat Reservation Report', statuses: ['Pending Check-in'], from: 14, to: 18 });
  await act(page, hetal.name, 'Check-in');
  await said(page, `Cannot check-in until ${day(15)}.`);
  expect(await statusOf(db, world.bookings.hetalFlat, 'flat_booking')).toBe('pending checkin');
});

test('cancelling a paid stay gives the money back as credit, an unpaid one gives none', async ({ staff, world, db, sent }) => {
  const { hetal, bhavin } = world.people;
  const page = await open(staff);
  await act(page, hetal.name, 'Cancel');
  await said(page, 'Booking cancelled successfully');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('admin cancelled');
  expect(await credit(db, hetal.cardno)).toBe(2100);
  expect((await payment(db, world.bookings.hetalStay)).status).toBe('credited');
  await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain(hetal.phone);

  await show(page, { statuses: ['Pending'], from: 4, to: 8 });
  await act(page, bhavin.name, 'Cancel');
  await said(page, 'Booking cancelled successfully');
  expect(await statusOf(db, world.bookings.bhavinStay)).toBe('admin cancelled');
  expect(await credit(db, bhavin.cardno)).toBe(0);

  await show(page, { statuses: ['Cancelled By Admin'], from: 0, to: 8 });
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).getByRole('link')).toHaveCount(0);
});

for (const [action, filter, ready] of [
  ['Cancel', 'Pending Check-in', async () => {}],
  ['Check-out', 'Checked-in', async (db, id) => db("UPDATE room_booking SET status = 'checkedin' WHERE bookingid = ?", [id])]
]) {
  test(`pressing ${action} twice gives the credit only once`, async ({ staff, stack, world, db }) => {
    test.fail(true, `known: two quick presses on ${action} give the same booking's credit back twice`);
    const id = world.bookings.hetalStay;
    await ready(db, id);
    await stack.control('POST /clock', { at: '09:00' });
    const page = await open(staff, { statuses: [filter] });
    // A screen tall enough that the link does not jump away after the first press.
    await page.setViewportSize({ width: 1400, height: 2000 });
    await stack.control('POST /network', { mode: 'slow', ms: 1000, match: `/${action === 'Cancel' ? 'cancel' : 'checkout'}/` });
    await rowOf(page, world.people.hetal.name).getByRole('link', { name: action, exact: true }).dblclick();
    await expect.poll(() => page.dialogs.length, { timeout: 15_000 }).toBe(2);
    expect(await credit(db, world.people.hetal.cardno)).toBe(2100);
  });
}

test('a flat stay is checked in and out, and an early leaver is credited to whoever paid', async ({ staff, world, db }) => {
  const { hetal, nitin } = world.people;
  const id = world.bookings.hetalFlat;
  await db('UPDATE flat_booking SET checkin = ?, checkout = ? WHERE bookingid = ?', [day(0), day(2), id]);
  const page = await open(staff, { type: 'Flat Reservation Report', statuses: ['Pending Check-in'] });
  await expect(rowOf(page, hetal.name)).toContainText('Flat');
  await act(page, hetal.name, 'Check-in');
  await said(page, 'Successfully checked in');
  expect(await statusOf(db, id, 'flat_booking')).toBe('checkedin');
  await show(page, { statuses: ['Checked-in'] });
  await act(page, hetal.name, 'Check-out');
  await said(page, /checked out/i);
  expect(await statusOf(db, id, 'flat_booking')).toBe('checkedout');
  expect(await credit(db, nitin.cardno)).toBe(1400);
});

test('cancelling a paid flat stay frees the flat and credits whoever paid', async ({ staff, world, db }) => {
  const page = await open(staff, { type: 'Flat Reservation Report', statuses: ['Pending Check-in'], from: 14, to: 18 });
  await act(page, world.people.hetal.name, 'Cancel');
  await said(page, /cancelled/i);
  expect(await statusOf(db, world.bookings.hetalFlat, 'flat_booking')).toBe('admin cancelled');
  expect(await credit(db, world.people.nitin.cardno)).toBe(1400);
});

/** A booking staff made and nobody has paid for yet. */
async function unpaid(api, db, cardno) {
  await api('POST', '/admin/stay/bookForMumukshu', { cardno, checkin_date: day(0), checkout_date: day(2), room_type: 'nac' }, 'roomAdmin');
  return (await one(db, "SELECT bookingid FROM room_booking WHERE cardno = ? AND status = 'pending'", [cardno])).bookingid;
}

test('Update Status marks an office payment as received and keeps the filters', async ({ staff, world, db, api }) => {
  const { asha } = world.people;
  const id = await unpaid(api, db, asha.cardno);
  const page = await open(staff, { statuses: ['Pending'] });
  await expect(rowOf(page, asha.name)).toContainText('cash pending');
  await act(page, asha.name, 'Update Status');
  await expect(page.getByLabel('Base Amount (₹):')).toHaveValue('1400');
  await expect(page.getByLabel('Waitlist Reason:')).toBeHidden();
  await page.getByRole('button', { name: 'Close' }).first().click();
  await expect(page.getByLabel('New Status:').first()).toBeHidden();

  await act(page, asha.name, 'Update Status');
  await page.getByLabel('New Status:').first().selectOption({ label: 'Pending Check-in (Payment Done)' });
  await page.getByLabel('Remarks (optional):').first().fill('paid in cash');
  const reloaded = page.waitForEvent('load');
  await page.locator('#roomStatusForm').getByRole('button', { name: 'Submit' }).click();
  await reloaded;
  expect(page.dialogs.at(-1)).toMatch(/success/i);
  expect(await statusOf(db, id)).toBe('pending checkin');
  expect(await payment(db, id)).toMatchObject({ status: 'completed', description: 'paid in cash' });
  await expect(page.getByLabel('Pending', { exact: true })).toBeChecked();
});

test('a waitlisted stay is sent for payment or cancelled from Update Status', async ({ staff, world, db }) => {
  const { jinal, dev } = world.people;
  const other = await insert(db, { id: 'room-desk-waiting', cardno: dev.cardno, from: 6, to: 8, status: 'waiting', roomno: 'WL', gender: 'M' });
  const page = await open(staff, { statuses: ['Waiting'], from: 5, to: 9 });
  await expect(rowOf(page, jinal.name)).toContainText('(No Room Available)');

  const change = async (who, status) => {
    await act(page, who, 'Update Status');
    await page.getByLabel('New Status:').first().selectOption({ label: status });
    const reloaded = page.waitForEvent('load');
    await page.locator('#roomStatusForm').getByRole('button', { name: 'Submit' }).click();
    await reloaded;
    await expect(rows(page).first()).toBeVisible();
  };
  await act(page, jinal.name, 'Update Status');
  await expect(page.getByLabel('Waitlist Reason:')).toHaveValue('No Room Available');
  await expect(page.getByLabel('Amount After Credits (₹):')).toHaveValue('1400');
  await page.getByRole('button', { name: 'Close' }).first().click();

  await change(jinal.name, 'Pending (Proceed to Payment)');
  expect(await statusOf(db, world.bookings.jinalStay)).toBe('pending');
  expect(await payment(db, world.bookings.jinalStay)).toMatchObject({ status: 'cash pending', cardno: jinal.cardno });
  expect(Number((await payment(db, world.bookings.jinalStay)).amount)).toBe(1400);

  await change(dev.name, 'Cancelled by Admin');
  expect(await statusOf(db, other)).toBe('admin cancelled');
});

test('Update Status says why when the change is no longer possible or cannot be sent', async ({ staff, stack, world, db }) => {
  const { jinal } = world.people;
  const page = await open(staff, { statuses: ['Waiting'], from: 5, to: 9 });
  const submit = () => page.locator('#roomStatusForm').getByRole('button', { name: 'Submit' }).click();
  await act(page, jinal.name, 'Update Status');
  await page.getByLabel('New Status:').first().selectOption({ label: 'Cancelled by Admin' });
  await db("UPDATE room_booking SET status = 'admin cancelled' WHERE bookingid = ?", [world.bookings.jinalStay]);
  await submit();
  await said(page, /same as before|already/i);
  await stack.control('POST /network', { mode: 'down', match: '/update_booking_status' });
  await submit();
  await said(page, 'Error while updating booking.');
});

test('a waitlisted flat stay is priced per night, sent for payment and then marked paid', async ({ staff, world, db }) => {
  const { jinal } = world.people;
  const id = world.bookings.jinalFlat;
  await db("UPDATE flat_booking SET hold_reason = 'MANUAL' WHERE bookingid = ?", [id]);
  const page = await open(staff, { type: 'Flat Reservation Report', statuses: ['Waiting'], from: 14, to: 28 });
  const change = async (label) => {
    await act(page, jinal.name, 'Update Status');
    await page.getByLabel('New Status:').first().selectOption({ label });
    const reloaded = page.waitForEvent('load');
    await page.locator('#roomStatusForm').getByRole('button', { name: 'Submit' }).click();
    await reloaded;
  };
  await act(page, jinal.name, 'Update Status');
  await expect(page.getByLabel('Waitlist Reason:')).toHaveValue('Manual Waitlist');
  await expect(page.getByLabel('Base Amount (₹):')).toHaveValue('8400');
  await page.getByRole('button', { name: 'Close' }).first().click();

  await change('Pending (Proceed to Payment)');
  expect(await statusOf(db, id, 'flat_booking')).toBe('pending');
  await show(page, { statuses: ['Pending'] });
  await change('Pending Check-in (Payment Done)');
  expect(await statusOf(db, id, 'flat_booking')).toBe('pending checkin');
  expect((await payment(db, id)).status).toBe('completed');
});

test("Update Status shows the credit of the person who pays", async ({ staff, world, db }) => {
  test.fail(true, "known: when someone else booked the stay, the window shows the guest's credit, not the payer's");
  const { asha, pooja } = world.people;
  await insert(db, { id: 'room-desk-booked-by', cardno: asha.cardno, bookedBy: pooja.cardno, from: 6, to: 8, status: 'waiting', roomno: 'WL' });
  const page = await open(staff, { statuses: ['Waiting'], from: 5, to: 9 });
  await act(page, asha.name, 'Update Status');
  await expect(page.getByLabel('Room Credits Available:')).toHaveValue('5000', { timeout: 1000 });
});

test('a room number typed in Update Status is saved', async ({ staff, world, db }) => {
  test.fail(true, 'known: the Room No box in Update Status is thrown away, the booking keeps no room');
  const page = await open(staff, { statuses: ['Waiting'], from: 5, to: 9 });
  await act(page, world.people.jinal.name, 'Update Status');
  await page.getByLabel('New Status:').first().selectOption({ label: 'Pending (Proceed to Payment)' });
  await page.getByLabel('Room No:').fill('19B');
  const reloaded = page.waitForEvent('load');
  await page.locator('#roomStatusForm').getByRole('button', { name: 'Submit' }).click();
  await reloaded;
  expect((await one(db, 'SELECT roomno FROM room_booking WHERE bookingid = ?', [world.bookings.jinalStay])).roomno).toBe('19B');
});

test('a stay over 9 nights is approved or rejected with the reason in front of staff', async ({ staff, world, db }) => {
  const { jinal, dev, nitin } = world.people;
  const flat = world.bookings.jinalFlat;
  const room = await insert(db, {
    id: 'room-desk-long', cardno: dev.cardno, from: 16, to: 19, status: 'waiting', roomno: 'WL', gender: 'M',
    hold: 'ROLLING_WINDOW_LIMIT', meta: { userReason: '<b>seva</b> this month', windowNights: 12, limit: 9 }
  });
  const page = await open(staff, { statuses: ['Waiting: Over 9 nights in 30 days'], from: 14, to: 28 });
  // Only long stays: the other waitlisted stay is left out.
  await expect(rows(page)).toHaveCount(1);
  await act(page, dev.name, 'Approve / Reject');
  const window_ = page.locator('#longerStayModal');
  await expect(window_).toContainText(dev.name);
  await expect(window_).toContainText('3 nights');
  await expect(window_).toContainText('12 nights in 30 days (limit 9)');
  await expect(window_).toContainText('<b>seva</b> this month');
  page.answer = false;
  await window_.getByRole('button', { name: 'Reject' }).click();
  await said(page, 'Reject this stay? The booking will be cancelled.');
  await window_.getByRole('button', { name: 'Close' }).click();
  await expect(window_).toBeHidden();
  expect(await statusOf(db, room)).toBe('waiting');

  await act(page, dev.name, 'Approve / Reject');
  let reloaded = page.waitForEvent('load');
  await window_.getByRole('button', { name: 'Reject' }).click();
  await reloaded;
  expect(await statusOf(db, room)).toBe('admin cancelled');

  await show(page, { type: 'Flat Reservation Report', statuses: ['Waiting: Over 9 nights in 30 days'] });
  await act(page, jinal.name, 'Approve / Reject');
  await expect(window_).toContainText('No reason given');
  reloaded = page.waitForEvent('load');
  await window_.getByRole('button', { name: 'Approve' }).click();
  await reloaded;
  expect(await statusOf(db, flat, 'flat_booking')).toBe('pending');
  const charge = await payment(db, flat);
  expect(charge).toMatchObject({ cardno: nitin.cardno, status: 'cash pending' });
  expect(Number(charge.amount)).toBe(8400);
});

test('names show as typed, and search, sorting and select all work on what is on screen', async ({ staff, world, db }) => {
  const { tricky, hetal } = world.people;
  await insert(db, { id: 'room-desk-tricky', cardno: tricky.cardno, from: 0, to: 9, status: 'pending checkin', roomno: '21B', gender: 'M' });
  const page = await open(staff, { statuses: ['Pending Check-in'] });
  await expect(rowOf(page, tricky.name)).toHaveCount(1);
  await expect(rows(page).locator('td b')).toHaveCount(0);

  await page.getByPlaceholder('Search...').fill('hetal');
  await expect(rows(page)).toHaveCount(1);
  await page.locator('#selectAllCheckbox').check();
  await expect(page.locator('#selectedCountText')).toHaveText('1 booking selected');
  await page.getByRole('button', { name: 'Clear Selection' }).click();
  await expect(page.locator('#bulkActionsBar')).toBeHidden();
  await page.getByPlaceholder('Search...').fill('');
  await expect(rows(page)).toHaveCount(2);

  const names = rows(page).locator('td:nth-child(4)');
  const nights = page.locator('#reportTable thead th', { hasText: 'Nights' });
  await nights.click();
  await expect(names).toHaveText([hetal.name, tricky.name]);
  await nights.click();
  await expect(names).toHaveText([tricky.name, hetal.name]);
});

async function download(page) {
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Excel' }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe('roomreport.xlsx');
  const book = XLSX.read(fs.readFileSync(await file.path()));
  expect(book.SheetNames).toEqual(['Room Report']);
  return XLSX.utils.sheet_to_json(book.Sheets['Room Report']);
}

test('the list downloads to Excel with each booking', async ({ staff, world }) => {
  const page = await open(staff);
  const [line, ...more] = await download(page);
  expect(more).toEqual([]);
  expect(line).toMatchObject({ bookingid: world.bookings.hetalStay, roomno: '19A', nights: 3, status: 'pending checkin' });
});

test('the Excel file says who each booking is for', async ({ staff, world }) => {
  test.fail(true, 'known: the downloaded Excel has no guest name, mobile number or payment status');
  const page = await open(staff);
  const [line] = await download(page);
  expect(Object.values(line)).toEqual(expect.arrayContaining([world.people.hetal.name]));
});

test('an empty result, a missing date and a refusal each say so', async ({ staff, stack }) => {
  const page = await open(staff);
  await show(page, { statuses: ['Cancelled By User'] });
  await expect(rows(page)).toHaveText('No bookings found for the selected date range and status filters.');
  await page.getByRole('button', { name: 'Download Excel' }).click();
  await said(page, 'No data available to download.');
  await page.getByLabel('Start Date:').evaluate((box) => (box.removeAttribute('required'), (box.value = '')));
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
  await said(page, 'Please select both Start and End Date.');
  await page.getByLabel('Start Date:').fill(day(0));
  await stack.control('POST /network', { mode: 'down', match: '_report' });
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
  await said(page, 'Failed to fetch');
  await stack.control('POST /network', { mode: 'up' });
  await page.evaluate(() => sessionStorage.setItem('token', 'no.longer.good'));
  const count = page.dialogs.length;
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(count);
});

test('a stay that covers the whole chosen range is listed', async ({ staff, world, db }) => {
  test.fail(true, 'known: a guest who arrived before the range and leaves after it is missing from the report');
  await insert(db, { id: 'room-desk-spanning', cardno: world.people.asha.cardno, from: -3, to: 6, status: 'checkedin' });
  const page = await open(staff, { statuses: ['Checked-in'] });
  await expect(rowOf(page, world.people.asha.name)).toHaveCount(1, { timeout: 1000 });
});

const tick = async (page, ...names) => {
  for (const name of names) await rowOf(page, name).getByRole('checkbox').check();
};

test('several bookings are checked in and out together, skipping those that do not fit', async ({ staff, stack, world, db }) => {
  const { hetal, vikram, asha } = world.people;
  await stack.control('POST /clock', { at: '09:00' });
  const own = await insert(db, { id: 'room-desk-bulk', cardno: asha.cardno, from: 0, to: 2, status: 'pending checkin' });
  const both = { statuses: ['Checked-in', 'Pending Check-in'] };
  const page = await open(staff, both);
  await tick(page, hetal.name, asha.name, vikram.name);
  await expect(page.locator('#selectedCountText')).toHaveText('3 bookings selected');

  page.answer = false;
  await press(page, /Bulk Check-in/);
  await said(page, "2 of 3 selected bookings are eligible for Check-in (in 'pending checkin' status).\n1 booking(s) will be skipped.");
  expect(await statusOf(db, own)).toBe('pending checkin');
  await press(page, /Bulk Check-in/);
  await said(page, 'Check-in completed:\n- Successfully updated: 2');
  expect(await statusOf(db, own)).toBe('checkedin');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('checkedin');

  await expect(page.locator('#bulkActionsBar')).toBeHidden();
  await tick(page, vikram.name, asha.name);
  await press(page, /Bulk Check-out/);
  await said(page, 'Check-out completed:\n- Successfully updated: 2');
  await leftEarly(db, own, asha.cardno);
  expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedout');
});

test('several bookings are cancelled together and failures are listed', async ({ staff, world, db }) => {
  const { hetal, asha } = world.people;
  const own = await insert(db, { id: 'room-desk-bulk', cardno: asha.cardno, from: 0, to: 2, status: 'pending checkin' });
  const page = await open(staff);
  await tick(page, hetal.name, asha.name);
  // A colleague cancels one while the list is open.
  await db("UPDATE room_booking SET status = 'cancelled' WHERE bookingid = ?", [own]);
  await press(page, /Bulk Cancel/);
  await said(page, `Cancel completed:\n- Successfully updated: 1\n- Failed: 1\n\nDetails:\nBooking ${own}: Booking not found`);
  expect(page.dialogs.at(-2)).toBe('Are you sure you want to Cancel 2 bookings?');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('admin cancelled');
  expect(await credit(db, hetal.cardno)).toBe(2100);
});

test('Update Status applies one choice to every ticked booking', async ({ staff, stack, world, db, api }) => {
  const { asha, hetal } = world.people;
  await stack.control('POST /clock', { at: '09:00' });
  const id = await unpaid(api, db, asha.cardno);
  const page = await open(staff, { statuses: ['Pending'] });
  const apply = async (label) => {
    fresh(page);
    await tick(page, asha.name);
    await page.locator('#bulkStatusUpdateBtn').click();
    await expect(page.locator('#bulkModalCount')).toHaveText('1 booking selected');
    await page.locator('#bulk_modal_status').selectOption({ label });
    await page.locator('#bulk_modal_description').fill('at the desk');
    await page.getByRole('button', { name: 'Apply to Selected' }).click();
    await expect.poll(() => page.dialogs.at(-1)).toContain('Status Update completed');
    await expect(page.locator('#bulkStatusUpdateBtn')).toBeHidden(); // the list has been read again and nothing is ticked
    return page.dialogs.at(-1);
  };
  expect(await apply('Waiting')).toContain('Cannot revert back to waiting');
  expect(await apply('Pending Check-in')).toContain('Successfully updated: 1');
  expect(await payment(db, id)).toMatchObject({ status: 'completed', description: 'at the desk' });
  await show(page, { statuses: ['Pending Check-in'] });
  expect(await apply('Checked-in')).toContain('Successfully updated: 1');
  await show(page, { statuses: ['Checked-in'] });
  expect(await apply('Checked-out')).toContain('Successfully updated: 1');
  await leftEarly(db, id, asha.cardno);

  await show(page, { statuses: ['Pending Check-in'] });
  await tick(page, hetal.name);
  await page.locator('#bulkStatusUpdateBtn').click();
  await page.locator('#closeBulkModal').click();
  await expect(page.locator('#bulk_modal_status')).toBeHidden();
  await page.locator('#bulkStatusUpdateBtn').click();
  await page.locator('#bulk_modal_status').selectOption({ label: 'Cancelled by Admin' });
  page.answer = false;
  await page.getByRole('button', { name: 'Apply to Selected' }).click();
  await said(page, "Are you sure you want to update 1 booking(s) to status 'admin cancelled'?");
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('pending checkin');
  await press(page, 'Apply to Selected');
  await said(page, 'Successfully updated: 1');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('admin cancelled');
});

test('flat bookings can be handled in bulk too', async ({ staff, world, db }) => {
  const { hetal, jinal } = world.people;
  const id = world.bookings.hetalFlat;
  await db('UPDATE flat_booking SET checkin = ?, checkout = ? WHERE bookingid = ?', [day(0), day(1), id]);
  const page = await open(staff, { type: 'Flat Reservation Report', statuses: ['Pending Check-in'] });
  await tick(page, hetal.name);
  await press(page, /Bulk Check-in/);
  await said(page, 'Check-in completed');
  await show(page, { statuses: ['Checked-in'] });
  await tick(page, hetal.name);
  await press(page, /Bulk Check-out/);
  await said(page, 'Check-out completed:\n- Successfully updated: 1');
  expect(await statusOf(db, id, 'flat_booking')).toBe('checkedout');
  await show(page, { statuses: ['Waiting'], from: 14, to: 28 });
  await tick(page, jinal.name);
  await press(page, /Bulk Cancel/);
  await said(page, 'Cancel completed:\n- Successfully updated: 1');
  expect(await statusOf(db, world.bookings.jinalFlat, 'flat_booking')).toBe('admin cancelled');
});

test('kiosk and gate staff cannot read the report or change a status', async ({ world, db, api, watched }) => {
  const id = world.bookings.jinalStay;
  for (const role of ['kioskAdmin', 'gateAdmin']) {
    for (const [method, path, body] of [
      ['GET', `/admin/stay/reservation_report?start_date=${day(0)}&end_date=${day(9)}`],
      ['PUT', '/admin/stay/update_booking_status', { bookingid: id, status: 'admin cancelled' }],
      ['PUT', `/admin/stay/flat_cancel/${world.bookings.hetalFlat}`]
    ]) {
      expect([401, 403], `${role} ${path}`).toContain((await api(method, path, body, role)).status);
    }
  }
  expect(await statusOf(db, id)).toBe('waiting');
  expect(await statusOf(db, world.bookings.hetalFlat, 'flat_booking')).toBe('pending checkin');
});
