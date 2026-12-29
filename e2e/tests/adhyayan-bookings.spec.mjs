// Adhyayan bookings: the lists behind each count, status changes with their seats, money and messages, and registering from the panel.
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const ADMIN = '/admin/adhyayan';
const list = (world, event = 'adhyayan', status = 'confirmed') => `${ADMIN}/adhyayanBookingslist.html?shibir_id=${world.events[event].id}&status=${status}`;
const person = (page, name) => page.locator('#waitlistTable tbody tr', { hasText: name });
const booking = async (db, id) => (await db('SELECT status FROM shibir_booking_db WHERE bookingid = ?', [id]))[0].status;
const money = async (db, id) => db('SELECT status, amount, discount, description FROM transactions WHERE bookingid = ?', [id]);
const seats = async (db, event) => (await db('SELECT available_seats a FROM shibir_db WHERE id = ?', [event.id]))[0].a;
const credit = async (db, who) => {
  const [{ credits }] = await db('SELECT credits FROM card_db WHERE cardno = ?', [who.cardno]);
  return (typeof credits === 'string' ? JSON.parse(credits) : credits)?.adhyayan || 0;
};
const giveCredit = (db, who, amount) => db('UPDATE card_db SET credits = ? WHERE cardno = ?', [JSON.stringify({ adhyayan: amount }), who.cardno]);
/** Puts a member in an Adhyayan, without a charge unless the status needs one. */
async function addBooking(db, world, id, who, event, status, ago = 0) {
  await db('INSERT INTO shibir_booking_db (bookingid, cardno, shibir_id, status, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NOW() - INTERVAL ? MINUTE, NOW())',
    [id, world.people[who].cardno, world.events[event].id, status, 'USER', ago]);
}
async function change(page, name, status, note = '') {
  page.dialogs.length = 0;
  await person(page, name).getByRole('link', { name: 'Update Booking Status' }).click();
  await expect(page.getByLabel('Booking ID:')).toHaveValue(/.+/);
  await page.getByLabel('Status:').selectOption({ label: status });
  await page.getByLabel('Description:').fill(note);
  await page.getByRole('button', { name: 'Update Status' }).click();
}
const EXTRA = 'e2e00000-0000-4000-8000-0000000009';

test('the confirmed list counts men and women, is searchable and downloads what it shows', async ({ staff, world, db }) => {
  await addBooking(db, world, `${EXTRA}01`, 'dev', 'adhyayan', 'confirmed');
  const page = await staff('adhyayanAdmin', list(world));
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`For ${world.events.adhyayan.name}`);
  await expect(page.getByText('Males: 1 | Females: 1').first()).toBeVisible();
  await expect(person(page, 'Hetal Desai').getByRole('cell')).toContainText(['1', world.bookings.hetalAdhyayan, 'Hetal Desai', world.people.hetal.phone, 'F', 'Mumbai', 'MUMUKSHU', 'confirmed']);
  await expect(person(page, 'Hetal Desai')).toContainText('completed');

  await page.getByPlaceholder('Search...').fill('dev');
  await expect(person(page, 'Hetal Desai')).toBeHidden();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  const book = XLSX.read(fs.readFileSync(await download.path()));
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  const hetal = rows.find((r) => r.Name === 'Hetal Desai');
  expect(hetal['Booking ID']).toBe(world.bookings.hetalAdhyayan);
  expect(String(hetal.Mobile)).toBe(world.people.hetal.phone);
  expect(hetal['Booking Status']).toBe('confirmed');
  expect(rows).toHaveLength(2);
});

test('the downloaded booking list has the payment status and staff comments shown on screen', async ({ staff, world, db }) => {
  test.fail(true, 'known: the Payment Status and Admin Comments columns of the download are empty');
  await db("UPDATE transactions SET description = 'paid at desk' WHERE bookingid = ?", [world.bookings.hetalAdhyayan]);
  const page = await staff('adhyayanAdmin', list(world));
  await expect(person(page, 'Hetal Desai')).toContainText('paid at desk');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  const book = XLSX.read(fs.readFileSync(await download.path()));
  const [hetal] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  expect(Object.values(hetal)).toEqual(expect.arrayContaining(['completed', 'paid at desk']));
});

test('each count opens its own list, oldest first', async ({ staff, world, db }) => {
  await addBooking(db, world, `${EXTRA}01`, 'asha', 'adhyayan', 'waiting', 5);
  await addBooking(db, world, `${EXTRA}02`, 'dev', 'adhyayan', 'waiting', 60);
  await addBooking(db, world, `${EXTRA}03`, 'leela', 'adhyayan', 'cancelled');
  await addBooking(db, world, `${EXTRA}04`, 'kishor', 'adhyayan', 'admin cancelled');
  const page = await staff('adhyayanAdmin', `${ADMIN}/adhyayanReport.html?location=Research%20Centre`);
  const counts = page.locator('tbody tr:not(.detail-row)', { hasText: world.events.adhyayan.name }).getByRole('cell');
  for (const [cell, names] of [[9, ['Bhavin Mody']], [10, ['Dev Mehta', 'Asha Mehta']], [15, ['Leela Shah']], [16, ['Kishor Shah']]]) {
    await expect(counts.nth(cell)).toHaveText(String(names.length));
    await counts.nth(cell).getByRole('link').click();
    await expect(page.locator('#waitlistTable tbody tr td:nth-child(3)')).toHaveText(names);
    await page.goBack();
  }
});

test('only a super admin is offered an action on a waiting booking', async ({ staff, world }) => {
  const page = await staff('adhyayanAdmin', list(world, 'adhyayanFull', 'waiting'));
  await expect(person(page, 'Jinal Nagda')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Update Booking Status' })).toHaveCount(0);
  const boss = await staff('admin', list(world, 'adhyayanFull', 'waiting'));
  await expect(boss.getByRole('link', { name: 'Update Booking Status' })).toHaveCount(1);
});

test('marking an unpaid booking as paid confirms it, keeps the note, and tells the member', async ({ staff, world, db, sent }) => {
  const id = world.bookings.bhavinAdhyayan;
  const page = await staff('adhyayanAdmin', list(world, 'adhyayan', 'pending'));
  await change(page, 'Bhavin Mody', 'Confirmed', 'cash received, receipt 41');
  await saw(page, 'Updated booking status');
  await page.waitForURL(new RegExp(`adhyayanBookingslist\\.html\\?shibir_id=${world.events.adhyayan.id}`));
  await expect(person(page, 'Bhavin Mody')).toContainText('cash received, receipt 41');

  expect(await booking(db, id)).toBe('confirmed');
  expect(await money(db, id)).toEqual([{ status: 'completed', amount: 500, discount: 0, description: 'cash received, receipt 41' }]);
  expect(await seats(db, world.events.adhyayan), 'the seat was already held').toBe(18);
  expect(await db('SELECT id FROM shibir_attendance_db WHERE bookingid = ?', [id])).toHaveLength(1);
  await expect.poll(async () => (await sent()).email.length).toBeGreaterThan(0);
  await expect.poll(async () => (await sent()).whatsapp.map((m) => m.to)).toContainEqual(expect.stringContaining(world.people.bhavin.phone));
});

test('cancelling a paid seat gives the money back as credit once and moves the longest-waiting member up', async ({ staff, world, db }) => {
  const id = world.bookings.hetalAdhyayan;
  await addBooking(db, world, `${EXTRA}01`, 'asha', 'adhyayan', 'waiting', 5);
  await addBooking(db, world, `${EXTRA}02`, 'dev', 'adhyayan', 'waiting', 60);
  const page = await staff('adhyayanAdmin', list(world));
  await change(page, 'Hetal Desai', 'Admin Cancelled');
  await saw(page, 'Updated booking status');

  expect(await booking(db, id)).toBe('admin cancelled');
  expect((await money(db, id))[0]).toMatchObject({ status: 'credited', description: 'credits added: 500' });
  expect(await credit(db, world.people.hetal)).toBe(500);
  expect(await booking(db, `${EXTRA}02`), 'Dev waited longest').toBe('pending');
  expect(await booking(db, `${EXTRA}01`)).toBe('waiting');
  expect((await money(db, `${EXTRA}02`))[0]).toMatchObject({ status: 'pending', amount: 500 });
  expect(await seats(db, world.events.adhyayan), 'the seat passed straight on').toBe(18);
});

test('cancelling with nobody waiting frees the seat, and an unpaid booking returns only the credit it used', async ({ staff, world, db }) => {
  const id = world.bookings.bhavinAdhyayan;
  await db('UPDATE transactions SET amount = 300, discount = 200 WHERE bookingid = ?', [id]);
  const page = await staff('officeAdmin', list(world, 'adhyayan', 'pending'));
  await change(page, 'Bhavin Mody', 'Admin Cancelled');
  await saw(page, 'Updated booking status');
  expect(await credit(db, world.people.bhavin)).toBe(200);
  expect(await seats(db, world.events.adhyayan)).toBe(19);
});

test('a super admin moves a waiting member to payment pending, and their credit comes off the charge', async ({ staff, world, db }) => {
  const e = world.events.adhyayan;
  await addBooking(db, world, `${EXTRA}01`, 'asha', 'adhyayan', 'waiting');
  await giveCredit(db, world.people.asha, 200);
  const page = await staff('admin', list(world, 'adhyayan', 'waiting'));
  await change(page, 'Asha Mehta', 'Payment Pending');
  await saw(page, 'Updated booking status');
  await page.waitForURL(/status=waiting/);
  expect(await booking(db, `${EXTRA}01`)).toBe('pending');
  expect((await money(db, `${EXTRA}01`))[0]).toMatchObject({ status: 'cash pending', amount: 300, discount: 200 });
  expect(await credit(db, world.people.asha)).toBe(0);
  expect(await seats(db, e)).toBe(17);
});

test('credit that covers the whole fee leaves the booking confirmed, not payment pending', async ({ staff, world, db }) => {
  test.fail(true, 'known: the booking stays payment pending although credit paid it in full');
  await addBooking(db, world, `${EXTRA}01`, 'asha', 'adhyayan', 'waiting');
  await giveCredit(db, world.people.asha, 800);
  const page = await staff('admin', list(world, 'adhyayan', 'waiting'));
  await change(page, 'Asha Mehta', 'Payment Pending');
  await saw(page, 'Updated booking status');
  expect(await credit(db, world.people.asha)).toBe(300);
  expect((await money(db, `${EXTRA}01`))[0].status).toBe('completed');
  expect(await booking(db, `${EXTRA}01`)).toBe('confirmed');
});

test('confirming a waiting booking leaves nothing owed', async ({ staff, world, db }) => {
  test.fail(true, 'known: the new charge stays unpaid on a confirmed booking');
  await addBooking(db, world, `${EXTRA}01`, 'asha', 'adhyayan', 'waiting');
  const page = await staff('admin', list(world, 'adhyayan', 'waiting'));
  await change(page, 'Asha Mehta', 'Confirmed', 'paid in cash');
  await saw(page, 'Updated booking status');
  expect(await booking(db, `${EXTRA}01`)).toBe('confirmed');
  expect((await money(db, `${EXTRA}01`))[0]).toMatchObject({ status: 'completed', amount: 500 });
});

test('changes that must be refused are refused with a reason and change nothing', async ({ staff, world, db }) => {
  const full = world.events.adhyayanFull;
  const page = await staff('admin', list(world, 'adhyayanFull', 'waiting'));
  for (const status of ['Confirmed', 'Payment Pending']) {
    await change(page, 'Jinal Nagda', status);
    await saw(page, /Error: .*(seat|full)/i);
    await page.waitForURL(/adhyayanBookingslist.*status=waiting/);
  }
  await change(page, 'Jinal Nagda', 'Waiting');
  await saw(page, 'Error: Status is same as before');
  expect(await booking(db, world.bookings.jinalAdhyayan)).toBe('waiting');
  expect(await seats(db, full)).toBe(0);
  expect(await money(db, world.bookings.jinalAdhyayan)).toEqual([]);

  await page.goto(page.url().replace(/adhyayanBookingslist.*/, `adhyayanBookingslist.html?shibir_id=${world.events.adhyayan.id}&status=confirmed`));
  await change(page, 'Hetal Desai', 'Payment Pending');
  await saw(page, "Confirmed booking's status cannot be changed to Payment Pending");
  await page.waitForURL(/adhyayanBookingslist/);
  await change(page, 'Hetal Desai', 'Waiting');
  await saw(page, 'Error: Invalid status');
  expect(await booking(db, world.bookings.hetalAdhyayan)).toBe('confirmed');
});

test('a cancelled booking cannot be brought back, and a lost connection is reported', async ({ staff, world, stack, db }) => {
  await addBooking(db, world, `${EXTRA}01`, 'leela', 'adhyayan', 'cancelled');
  const page = await staff('adhyayanAdmin', list(world, 'adhyayan', 'cancelled'));
  await change(page, 'Leela Shah', 'Confirmed');
  await saw(page, /already cancelled/i);
  await page.waitForURL(/adhyayanBookingslist/);
  await page.goto(stack.panel + list(world));
  await expect(person(page, 'Hetal Desai')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/adhyayan/status' });
  await change(page, 'Hetal Desai', 'Admin Cancelled');
  await saw(page, 'Failed to update booking status');
  expect(await booking(db, world.bookings.hetalAdhyayan)).toBe('confirmed');
});

test('two staff cancelling the same booking together give one credit and free one seat', async ({ staff, world, stack, db }) => {
  test.fail(true, 'known: two cancellations at once both pay the credit and both promote someone');
  await addBooking(db, world, `${EXTRA}01`, 'asha', 'adhyayan', 'waiting', 60);
  await addBooking(db, world, `${EXTRA}02`, 'dev', 'adhyayan', 'waiting', 5);
  const address = `${ADMIN}/adhyayanStatusUpdate.html?bookingIdParam=${world.bookings.hetalAdhyayan}&shibirIdParam=${world.events.adhyayan.id}&statusParam=confirmed`;
  const pages = [await staff('adhyayanAdmin', address), await staff('officeAdmin', address)];
  const held = [];
  for (const page of pages) {
    await page.route('**/adhyayan/status', (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      held.push(route);
      if (held.length === 2) held.forEach((r) => r.continue());
    });
    await page.getByLabel('Status:').selectOption({ label: 'Admin Cancelled' });
  }
  await Promise.all(pages.map((p) => p.getByRole('button', { name: 'Update Status' }).click()));
  for (const page of pages) await saw(page, /./);
  expect(await credit(db, world.people.hetal)).toBe(500);
  expect(await db("SELECT bookingid FROM shibir_booking_db WHERE status = 'pending' AND bookingid LIKE '%00000000090_'")).toHaveLength(1);
});

test('after a change made from the menu page, staff land on that Adhyayan\'s list', async ({ staff, world, db }) => {
  test.fail(true, 'known: from the menu the page sends staff to the list of Adhyayan "null"');
  const page = await staff('adhyayanAdmin', `${ADMIN}/index.html`);
  await page.getByRole('link', { name: 'Adhyayan Status Update' }).click();
  await page.getByLabel('Shibir ID:').fill(String(world.events.adhyayan.id));
  await page.getByLabel('Booking ID:').fill(world.bookings.bhavinAdhyayan);
  await page.getByLabel('Status:').selectOption({ label: 'Confirmed' });
  await page.getByRole('button', { name: 'Update Status' }).click();
  await saw(page, 'Updated booking status');
  expect(await booking(db, world.bookings.bhavinAdhyayan)).toBe('confirmed');
  await expect(person(page, 'Hetal Desai')).toBeVisible({ timeout: 3000 });
});

test('the Raj centre Utsav admin, who is offered the status page, can use it', async ({ staff, world, db }) => {
  test.fail(true, 'known: the backend refuses this role, so the page it is given cannot save');
  const page = await staff('utsavAdminRaj', `${ADMIN}/adhyayanStatusUpdate.html?bookingIdParam=${world.bookings.bhavinAdhyayan}&shibirIdParam=${world.events.adhyayan.id}&statusParam=pending`);
  await page.getByRole('button', { name: 'Update Status' }).click();
  await saw(page, /./);
  expect(await booking(db, world.bookings.bhavinAdhyayan)).toBe('confirmed');
});

test('Add Attendance fills the gap once, and says so when it is already there', async ({ staff, world, db }) => {
  const id = world.bookings.hetalAdhyayan;
  const page = await staff('adhyayanAdmin', list(world));
  const second = await staff('officeAdmin', list(world));
  await expect(second.getByRole('button', { name: 'Add Attendance' })).toBeVisible();
  await person(page, 'Hetal Desai').getByRole('button', { name: 'Add Attendance' }).click();
  await saw(page, 'Attendance record created successfully');
  await expect(person(page, 'Hetal Desai')).toContainText('✔ Added');
  await person(second, 'Hetal Desai').getByRole('button', { name: 'Add Attendance' }).click();
  await saw(second, 'Attendance record already exists');
  await expect(person(second, 'Hetal Desai')).toContainText('✔ Added');
  expect(await db('SELECT days FROM shibir_attendance_db WHERE bookingid = ?', [id])).toEqual([{ days: 3 }]);
});

test('Add Attendance says why when it fails', async ({ staff, world, stack }) => {
  const page = await staff('adhyayanAdmin', list(world));
  const add = person(page, 'Hetal Desai').getByRole('button', { name: 'Add Attendance' });
  await expect(add).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('token', 'expired'));
  await add.click();
  await saw(page, 'Unauthorized');
  await stack.control('POST /network', { mode: 'down', match: '/attendance/create' });
  await add.click();
  await saw(page, 'Something went wrong');
  await expect(add).toBeVisible();
});

// ---- Registering from the panel ----

async function addPerson(page, phone, name) {
  const at = await page.locator('#tableBody tr').count();
  await page.getByRole('button', { name: '+ Add Row' }).click();
  const last = page.locator('#tableBody tr').nth(at);
  await last.getByPlaceholder('Mobile').fill(phone);
  await last.getByPlaceholder('Mobile').blur();
  if (name) await expect(last.locator('[data-f="name"]')).toHaveValue(name);
  return last;
}

test('office staff register two members from the report: seats held, charges raised, credit used, messages sent', async ({ staff, world, db, sent }) => {
  const e = world.events.adhyayan;
  await giveCredit(db, world.people.dev, 500);
  const page = await staff('officeAdmin', `${ADMIN}/adhyayanReport.html?location=Research%20Centre`);
  await page.locator('tbody tr:not(.detail-row)', { hasText: e.name }).getByText('▶').click();
  await page.getByRole('link', { name: /Register Mumukshu/ }).filter({ visible: true }).click();
  await expect(page.getByLabel('Select Adhyayan').or(page.locator('#adhyayanSelect'))).toHaveValue(String(e.id));

  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'Please add at least one valid Mumukshu');

  await addPerson(page, world.people.asha.phone, 'Asha Mehta');
  const extra = await addPerson(page, world.people.rohan.phone, 'Rohan Doshi');
  await addPerson(page, world.people.dev.phone, 'Dev Mehta');
  await extra.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('#tableBody tr td:first-child')).toHaveText(['1', '2']);
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'Adhyayan registrations completed');
  await page.waitForURL(/adhyayanBookingslist/);

  const made = await db('SELECT b.cardno, b.status, t.status paid, t.amount, t.discount FROM shibir_booking_db b JOIN transactions t ON t.bookingid = b.bookingid WHERE b.shibir_id = ? AND b.cardno IN (?, ?) ORDER BY b.cardno',
    [e.id, world.people.asha.cardno, world.people.dev.cardno]);
  expect(made).toEqual([
    { cardno: world.people.asha.cardno, status: 'pending', paid: 'pending', amount: 500, discount: 0 },
    { cardno: world.people.dev.cardno, status: 'confirmed', paid: 'completed', amount: 0, discount: 500 }
  ]);
  expect(await seats(db, e)).toBe(16);
  await expect.poll(async () => (await sent()).whatsapp.map((m) => m.to)).toEqual(
    expect.arrayContaining([expect.stringContaining(world.people.asha.phone), expect.stringContaining(world.people.dev.phone)]));
});

test('a full or closed Adhyayan takes the member on the waiting list, and a second booking is refused', async ({ staff, world, db }) => {
  const full = world.events.adhyayanFull;
  const page = await staff('officeAdmin', `${ADMIN}/adhyayanRegistration.html?shibir_id=${full.id}`);
  await addPerson(page, world.people.asha.phone, 'Asha Mehta');
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'Adhyayan registrations completed');
  expect(await db('SELECT status FROM shibir_booking_db WHERE cardno = ? AND shibir_id = ?', [world.people.asha.cardno, full.id])).toEqual([{ status: 'waiting' }]);
  expect(await seats(db, full)).toBe(0);

  await db("UPDATE shibir_db SET status = 'closed' WHERE id = ?", [world.events.adhyayan.id]);
  await page.waitForURL(/adhyayanBookingslist/); // the page goes there by itself after a registration
  await page.goto(page.url().replace(/adhyayanBookingslist.*/, 'adhyayanRegistration.html'));
  await expect(page.getByRole('button', { name: '+ Add Row' })).toBeDisabled();
  await page.locator('#adhyayanSelect').selectOption(String(world.events.adhyayan.id));
  await addPerson(page, world.people.hetal.phone, 'Hetal Desai');
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'Adhyayan already booked');
  await page.locator('#adhyayanSelect').selectOption(String(world.events.adhyayan.id));
  await page.locator('#adhyayanSelect').selectOption('');
  await expect(page.locator('#tableBody tr')).toHaveCount(0);
  await page.locator('#adhyayanSelect').selectOption(String(world.events.adhyayan.id));
  await addPerson(page, world.people.dev.phone, 'Dev Mehta');
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'Adhyayan registrations completed');
  expect(await db('SELECT status FROM shibir_booking_db WHERE cardno = ? AND shibir_id = ?', [world.people.dev.cardno, world.events.adhyayan.id])).toEqual([{ status: 'waiting' }]);
  expect(await seats(db, world.events.adhyayan)).toBe(18);
});

for (const role of ['adhyayanAdmin', 'adhyayanAdminRaj']) {
  test(`${role} can find a member by mobile number on the registration page`, async ({ staff, world }) => {
    test.fail(true, 'known: the backend refuses this role the mobile number search, so nobody can be registered');
    const page = await staff(role, `${ADMIN}/adhyayanRegistration.html?shibir_id=${world.events.adhyayan.id}`);
    const answer = page.waitForResponse(/by-mobile/);
    const added = await addPerson(page, world.people.asha.phone);
    await answer;
    await expect(added.locator('[data-f="name"]')).toHaveValue('Asha Mehta', { timeout: 2000 });
  });
}

test('changing a row to an unknown number clears the person found before', async ({ staff, world }) => {
  const page = await staff('officeAdmin', `${ADMIN}/adhyayanRegistration.html?shibir_id=${world.events.adhyayan.id}`);
  const added = await addPerson(page, world.people.asha.phone, 'Asha Mehta');
  const answer = page.waitForResponse(/by-mobile/);
  await added.getByPlaceholder('Mobile').fill('5999999999');
  await added.getByPlaceholder('Mobile').blur();
  await answer;
  await expect(added.locator('[data-f="cardno"]')).toHaveValue('');
  await expect(added.locator('[data-f="name"]')).toHaveValue('');
});

test('a short number is not looked up, and a lost lookup does not break the form', async ({ staff, world, stack }) => {
  const page = await staff('officeAdmin', `${ADMIN}/adhyayanRegistration.html?shibir_id=${world.events.adhyayan.id}`);
  let asked = 0;
  page.on('request', (r) => (asked += r.url().includes('by-mobile') ? 1 : 0));
  await addPerson(page, '500000');
  await stack.control('POST /network', { mode: 'down', match: 'by-mobile' });
  const added = await addPerson(page, world.people.asha.phone);
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect(added.locator('[data-f="name"]')).toHaveValue('');
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'Please add at least one valid Mumukshu');
});

test('pressing Submit twice books the member once', async ({ staff, world, db }) => {
  test.fail(true, 'known: two submits make two bookings, two charges and take two seats');
  const e = world.events.adhyayan;
  const page = await staff('officeAdmin', `${ADMIN}/adhyayanRegistration.html?shibir_id=${e.id}`);
  await addPerson(page, world.people.asha.phone, 'Asha Mehta');
  const held = [];
  await page.route('**/adhyayan/booking/admin', (route) => (route.request().method() === 'POST' ? held.push(route) : route.continue()));
  await page.getByRole('button', { name: 'Submit' }).dblclick();
  // Both are let go together. A page that sends only one is let go after a moment.
  await expect.poll(() => held.length, { timeout: 1500 }).toBe(2).catch(() => {});
  const answers = held.map(() => page.waitForEvent('requestfinished', (r) => r.url().includes('/booking/admin') && r.method() === 'POST').catch(() => {}));
  held.forEach((r) => r.continue());
  await Promise.race([Promise.all(answers), page.waitForURL(/adhyayanBookingslist/)]);
  await page.waitForURL(/adhyayanBookingslist/);
  expect(await db('SELECT bookingid FROM shibir_booking_db WHERE cardno = ?', [world.people.asha.cardno])).toHaveLength(1);
});

test('a deleted Adhyayan is not offered for registration', async ({ staff, world, db }) => {
  test.fail(true, 'known: deleted Adhyayans stay in the registration list');
  await db("UPDATE shibir_db SET status = 'deleted' WHERE id = ?", [world.events.adhyayanFree.id]);
  const page = await staff('officeAdmin', `${ADMIN}/adhyayanRegistration.html`);
  await expect(page.locator('#adhyayanSelect option')).not.toHaveCount(1);
  await expect(page.locator('#adhyayanSelect option', { hasText: world.events.adhyayanFree.name })).toHaveCount(0, { timeout: 1000 });
});
