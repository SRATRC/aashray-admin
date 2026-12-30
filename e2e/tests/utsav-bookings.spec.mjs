// The Utsav bookings list: finding people, changing one or many statuses, and the money that moves.
import { test, expect, saw, swap } from '../test.mjs';
import { day, download, row } from './utsav.helpers.mjs';

const list = (status, utsav = 1) => `/admin/utsav/utsavBookingslist.html?utsavId=${utsav}&status=${status}`;
const lines = (page) => page.locator('#utsavTable tbody tr:visible');
const credit = async (db, p) => (await db('SELECT credits FROM card_db WHERE cardno = ?', [p.cardno]))[0].credits?.utsav || 0;
const stored = async (db, id) =>
  (await db('SELECT b.status, b.packageid, b.roomno, t.status paid, t.amount FROM utsav_booking b LEFT JOIN transactions t ON t.id = (SELECT MAX(id) FROM transactions WHERE bookingid = b.bookingid) WHERE b.bookingid = ?', [id]))[0];
const seats = async (db, id = 1) => (await db('SELECT available_seats a FROM utsav_db WHERE id = ?', [id]))[0].a;

async function setStatus(page, name, status, { credits, note } = {}) {
  await row(page, name).getByRole('button', { name: /Update Status/ }).click();
  await page.locator('#modalStatus').selectOption({ label: status });
  if (credits) await page.locator('#modalIssueCredits').selectOption({ label: credits });
  if (note) await page.locator('#modalDescription').fill(note);
  await page.locator('#statusModal').getByRole('button', { name: 'Update Status' }).click();
}

async function changeTo(page, name, pkg) {
  await row(page, name).getByRole('button', { name: /Change Package/ }).click();
  const select = page.locator('#cpModalNewPackage');
  await expect(select.locator('option', { hasText: pkg })).toHaveCount(1);
  await select.selectOption({ label: await select.locator('option', { hasText: pkg }).textContent() });
  return page.locator('#cpImpactContent');
}

const search = async (page, text) => {
  await page.locator('#utsavTable .enhanced-header').first().waitFor(); // from here on the list listens to the search box
  await page.getByPlaceholder('Search...').fill(text);
};
test('staff open the unpaid list from the report, filter, sum it up by centre and download it', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/utsavReport.html?location=Research%20Centre');
  await row(page, world.events.utsav.name).locator('a[href*="status=pending"]').click();
  await expect(page.locator('#utsavName')).toHaveText(`For ${world.events.utsav.name}`);
  await expect(page.locator('#tableContainer')).toContainText('Total registrations: 2');
  await expect(row(page, world.people.bhavin.name)).toContainText('Last Two Days');

  const all = await download(page, page.getByRole('button', { name: 'Download All Registrations' }));
  expect(all.name).toBe('utsav_all_packages.xlsx');
  expect(all.first.map((r) => [String(r['Booked For']), r['Booking Status'], r['Transaction Status']]).sort()).toEqual([
    [world.people.bhavin.cardno, 'pending', 'pending'],
    [world.people.tricky.cardno, 'cash pending', 'cash pending']
  ]);

  await page.locator('#packageFilter').selectOption({ label: 'Last Two Days (1)' });
  await expect(lines(page)).toHaveCount(1);
  const one = await download(page, page.getByRole('button', { name: 'Download This Package Registrations' }));
  expect(one.first).toHaveLength(1);
  expect(one.first[0]).toMatchObject({ Name: world.people.bhavin.name, 'Package Name': 'Last Two Days' });

  await page.locator('#packageFilter').selectOption('all');
  await expect(lines(page)).toHaveCount(2);

  await page.getByRole('button', { name: /Center-wise/ }).click();
  const summary = page.locator('#centerSummaryModal');
  await expect(row(summary, 'GRAND TOTAL')).toContainText('2');
  const mumbai = summary.locator('tbody tr').filter({ hasText: 'Mumbai' }).first();
  await mumbai.click();
  await expect(summary.locator('tr[data-parent="center-Mumbai"]').first()).toBeVisible();
  await summary.locator('tbody tr').filter({ hasText: 'All Centers' }).filter({ hasText: 'Last Two Days' }).click();
  await expect(summary.locator('tr[data-parent="pkg-Last_Two_Days"]')).toBeVisible();
  const sheet = await download(page, summary.getByRole('button', { name: 'Download Summary Excel' }));
  expect(Object.keys(sheet.sheets)).toEqual(['Center Summary', 'Package Breakdown']);
  expect(sheet.first.find((r) => r.Center === 'GRAND TOTAL')).toMatchObject({ Total: 2 });
  await summary.locator('.close').click();
  await expect(summary).toBeHidden();
});

test('the search box narrows the list', async ({ staff, world }) => {
  const page = await staff('utsavAdmin', list('pending'));
  await search(page, 'bhavin');
  await expect(lines(page)).toHaveCount(1);
  await expect(row(page, world.people.bhavin.name)).toBeVisible();
  await search(page, '');
  await expect(lines(page)).toHaveCount(2);
});

test('the search box still works after choosing a package', async ({ staff }) => {
  test.fail(true, 'known: after a package is chosen, the search box does nothing until the page is reloaded.');
  const page = await staff('utsavAdmin', list('pending'));
  await search(page, '');
  await page.locator('#packageFilter').selectOption({ label: 'Last Two Days (1)' });
  await expect(lines(page)).toHaveCount(1);
  await page.locator('#utsavTable .enhanced-header').first().waitFor(); // each list gets its search a moment after it is drawn; a person is never faster
  await page.locator('#packageFilter').selectOption('all');
  await expect(lines(page)).toHaveCount(2);
  await search(page, 'bhavin');
  await expect(lines(page)).toHaveCount(1);
});

test('a list with nobody on it says so', async ({ staff }) => {
  const page = await staff('utsavAdmin', list('waiting'));
  await expect(page.getByText('No bookings available.')).toBeVisible();
});

test('confirming an unpaid booking marks it paid and tells the member', async ({ staff, world, db, sent }) => {
  const page = await staff('utsavAdmin', list('pending'));
  await setStatus(page, world.people.bhavin.name, 'Confirmed', { note: 'paid at office' });
  await saw(page, /updated/i);
  expect(await stored(db, world.bookings.bhavinUtsav)).toMatchObject({ status: 'confirmed', paid: 'completed', amount: 1800 });
  await expect.poll(async () => JSON.stringify(await sent())).toContain('bhavin@example.invalid');
});

test('the list shows the new status right after a change', async ({ staff, world }) => {
  test.fail(true, 'known: the bookings table keeps the old status after Update Status until the page is reloaded.');
  const page = await staff('utsavAdmin', list('pending'));
  await setStatus(page, world.people.bhavin.name, 'Confirmed');
  await saw(page, /updated/i);
  await expect(row(page, world.people.bhavin.name)).toContainText('confirmed', { timeout: 3000 });
});

test('an admin cancel with credit gives the money back once, even if pressed twice', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', list('confirmed'));
  await row(page, world.people.hetal.name).getByRole('button', { name: /Update Status/ }).click();
  await expect(page.locator('#modalIssueCredits')).toBeHidden();
  await page.locator('#modalStatus').selectOption('admin cancelled');
  await page.locator('#modalIssueCredits').selectOption('yes');
  await page.locator('#statusModal').getByRole('button', { name: 'Update Status' }).dblclick();
  await saw(page, /updated/i);
  await expect.poll(() => stored(db, world.bookings.hetalUtsav)).toMatchObject({ status: 'admin cancelled', paid: 'credited' });
  expect(await credit(db, world.people.hetal)).toBe(4000);
  expect(await seats(db)).toBe(97);
});

test('an admin cancel without credit keeps the money and frees the seat', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', list('confirmed'));
  await row(page, world.people.hetal.name).getByRole('button', { name: /Update Status/ }).click();
  await page.locator('#modalStatus').selectOption('admin cancelled');
  await page.locator('#modalStatus').selectOption('confirmed');
  await expect(page.locator('#modalIssueCredits')).toBeHidden();
  await page.locator('#closeStatusModal').click();
  await setStatus(page, world.people.hetal.name, 'Admin Cancelled');
  await saw(page, /updated/i);
  expect(await stored(db, world.bookings.hetalUtsav)).toMatchObject({ status: 'admin cancelled', paid: 'completed' });
  expect(await credit(db, world.people.hetal)).toBe(0);
  expect(await seats(db)).toBe(97);
});

test('refused changes say why and store nothing', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', list('pending'));
  await setStatus(page, world.people.bhavin.name, 'Payment Pending');
  await saw(page, 'Error: Status is same as before');
  await setStatus(page, world.people.bhavin.name, 'Waiting');
  await saw(page, 'Error: Invalid status transition to waiting');
  expect(await stored(db, world.bookings.bhavinUtsav)).toMatchObject({ status: 'pending', paid: 'pending' });
});

test('a waiting person can be asked to pay only when there is a seat, and cancelling removes their meals', async ({ staff, world, db }) => {
  const meals = async () => (await db('SELECT COUNT(*) n FROM food_db WHERE cardno = ? AND (lunch = 1)', [world.people.jinal.cardno]))[0].n;
  const page = await staff('utsavAdmin', list('waiting', 2));
  await setStatus(page, world.people.jinal.name, 'Payment Pending');
  await saw(page, /no seats/i);
  await db('UPDATE utsav_db SET available_seats = 1 WHERE id = 2');
  await setStatus(page, world.people.jinal.name, 'Payment Pending');
  await expect.poll(() => stored(db, world.bookings.jinalUtsav)).toMatchObject({ status: 'pending', paid: 'pending', amount: 2500 });
  expect(await seats(db, 2)).toBe(0);
  expect(await meals()).toBe(3);

  await swap(page, 'waiting', 'pending');
  await setStatus(page, world.people.jinal.name, 'Admin Cancelled');
  await expect.poll(() => stored(db, world.bookings.jinalUtsav)).toMatchObject({ status: 'admin cancelled' });
  expect(await meals()).toBe(0);
  expect(await seats(db, 2)).toBe(1);
});

test('many bookings are changed together and the ones that cannot be are listed', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', list('pending'));
  const bar = page.locator('#bulkActionBar');
  const all = page.locator('#selectAllBookings');
  await row(page, world.people.bhavin.name).getByRole('checkbox').check();
  await expect(bar).toContainText('1 booking selected');
  await page.getByRole('button', { name: 'Clear Selection' }).click();
  await expect(bar).toBeHidden();
  await all.check();
  await expect(bar).toContainText('2 bookings selected');
  await all.uncheck();
  await expect(bar).toBeHidden();
  await all.check();

  await page.getByPlaceholder('Search...').fill('bhavin');
  await page.locator('#openBulkStatusModalBtn').click();
  await expect(page.locator('#bulkModalSelectionSummary')).toContainText('(1 currently hidden');
  await page.locator('#bulkModalStatus').selectOption('admin cancelled');
  await expect(page.locator('#bulkIssueCredits')).toBeVisible();
  await page.locator('#bulkModalStatus').selectOption('confirmed');
  await expect(page.locator('#bulkIssueCredits')).toBeHidden();
  await page.locator('#bulkModalDescription').fill('counter');

  page.answer = false;
  await page.getByRole('button', { name: 'Apply to Selected' }).click();
  await saw(page, "update 2 bookings to 'Confirmed'?");
  expect(await stored(db, world.bookings.bhavinUtsav)).toMatchObject({ status: 'pending' });

  await page.getByRole('button', { name: 'Apply to Selected' }).click();
  await saw(page, /Successful: 1\s+Failed: 1/);
  await saw(page, world.bookings.trickyUtsav);
  await expect.poll(() => stored(db, world.bookings.bhavinUtsav)).toMatchObject({ status: 'confirmed', paid: 'completed' });
  expect(await stored(db, world.bookings.trickyUtsav)).toMatchObject({ status: 'cash pending' });
});

test('bulk cancel warns about credit and returns it to everyone picked', async ({ staff, world, db }) => {
  const page = await staff('admin', list('confirmed'));
  await page.locator('#selectAllBookings').check();
  await page.locator('#openBulkStatusModalBtn').click();
  await page.locator('#closeBulkStatusModal').click();
  await expect(page.locator('#bulkStatusModal')).toBeHidden();
  await page.locator('#openBulkStatusModalBtn').click();
  await page.locator('#bulkModalStatus').selectOption('admin cancelled');
  await page.locator('#bulkIssueCredits').selectOption('yes');
  await page.getByRole('button', { name: 'Apply to Selected' }).click();
  await saw(page, 'Credits will be issued.');
  await saw(page, /Successful: 2\s+Failed: 0/);
  expect(await credit(db, world.people.hetal)).toBe(4000);
  expect(await credit(db, world.people.leela)).toBe(4000);
  expect(await seats(db)).toBe(98);
});

test('a cheaper package keeps the booking confirmed and returns the difference as credit', async ({ staff, world, db }) => {
  await db('UPDATE utsav_booking SET bookedBy = ? WHERE bookingid = ?', [world.people.nitin.cardno, world.bookings.leelaUtsav]);
  await db(`UPDATE utsav_packages_db SET ending_meal = '["lunch"]' WHERE id = 2`);
  const page = await staff('utsavAdmin', list('confirmed'));
  const booked = await changeTo(page, world.people.leela.name, 'Last Two Days');
  await expect(booked).toContainText(`deposited back to booker: ${world.people.nitin.name}`);
  await page.locator('#closeChangePackageModal').click();

  const preview = await changeTo(page, world.people.hetal.name, 'Last Two Days');
  await expect(preview).toContainText('₹2,200 surplus credit');
  await expect(preview).toContainText('3 days dropped');
  await expect(preview).toContainText('-Breakfast & Dinner cancelled');
  await page.locator('#cpModalRoomNo').fill('Room 21_A');
  await page.getByRole('button', { name: 'Change Package', exact: true }).click();
  await saw(page, 'Package changed successfully');
  await expect.poll(() => stored(db, world.bookings.hetalUtsav)).toMatchObject({ status: 'confirmed', packageid: 2, roomno: 'Room 21_A', paid: 'completed' });
  expect(await credit(db, world.people.hetal)).toBe(2200);
  await expect(row(page, world.people.hetal.name)).toContainText('Last Two Days');
});

test('a dearer package shows what is still owed, after using wallet credit', async ({ staff, world, db }) => {
  const { pooja, bhavin } = world.people;
  await db("INSERT INTO utsav_booking (bookingid, cardno, utsavid, packageid, arrival, volunteer, status, updatedBy, createdAt, updatedAt) VALUES ('pooja-utsav', ?, 1, 2, 'self', 'none', 'confirmed', 'USER', NOW(), NOW())", [pooja.cardno]);
  await db("INSERT INTO transactions (cardno, bookingid, category, amount, status, updatedBy, createdAt, updatedAt) VALUES (?, 'pooja-utsav', 'utsav', 1800, 'completed', 'USER', NOW(), NOW())", [pooja.cardno]);
  const page = await staff('utsavAdmin', list('confirmed'));
  await expect(await changeTo(page, pooja.name, 'Whole Utsav')).toContainText('pending balance of ₹700');
  await page.getByRole('button', { name: 'Change Package', exact: true }).click();
  await saw(page, 'Package changed successfully');
  await expect.poll(() => stored(db, 'pooja-utsav')).toMatchObject({ packageid: 1, amount: 700, paid: 'cash pending', status: 'cash pending' });
  expect(await credit(db, pooja)).toBe(0);

  await swap(page, 'confirmed', 'pending');
  const preview = await changeTo(page, bhavin.name, 'Whole Utsav');
  await expect(preview).toContainText('unpaid balance');
  await expect(preview).toContainText('pending balance of ₹2,200');
  await page.getByRole('button', { name: 'Change Package', exact: true }).click();
  await expect.poll(() => stored(db, world.bookings.bhavinUtsav)).toMatchObject({ packageid: 1, amount: 4000, status: 'cash pending' });
});

test('after a staff upgrade leaves money owing, Utsav staff can still cancel the booking', async ({ staff, world, db }) => {
  test.fail(true, 'known: a booking left cash pending can no longer be confirmed, cancelled or moved by Utsav staff.');
  const page = await staff('utsavAdmin', list('pending'));
  await setStatus(page, world.people.tricky.cardno, 'Admin Cancelled');
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(await stored(db, world.bookings.trickyUtsav)).toMatchObject({ status: 'admin cancelled' });
});

test('other price changes say what happens: waiting, free, and same price', async ({ staff, world, db }) => {
  const add = (utsav, name, amount, from, to) =>
    db('INSERT INTO utsav_packages_db (utsavid, name, start_date, end_date, amount, updatedBy, createdAt, updatedAt) VALUES (?,?,?,?,?, "t", NOW(), NOW())', [utsav, name, day(from), day(to), amount]);
  await add(2, 'One day only', 900, 48, 48);
  await add(3, 'Free day', 0, 0, 0);
  await add(1, 'Same price', 4000, 34, 38);
  const page = await staff('utsavAdmin', list('waiting', 2));
  await expect(await changeTo(page, world.people.jinal.name, 'One day only')).toContainText('₹0 charged now');
  await page.getByRole('button', { name: 'Change Package', exact: true }).click();
  await saw(page, 'Package changed successfully');
  expect((await stored(db, world.bookings.jinalUtsav)).status).toBe('waiting');
  page.dialogs.length = 0;

  await swap(page, /utsavId=.*/, 'utsavId=1&status=confirmed');
  await expect(await changeTo(page, world.people.hetal.name, 'Same price')).toContainText('No additional payment required');

  await swap(page, /utsavId=.*/, 'utsavId=3&status=confirmed');
  const preview = await changeTo(page, world.people.chirag.name, 'Free day');
  await expect(preview).toContainText('Full previous amount of ₹3,000 will be credited back');
  await expect(preview).toContainText('will remain Checked In');
  await page.getByRole('button', { name: 'Change Package', exact: true }).click();
  await saw(page, 'Package changed successfully');
  expect(await credit(db, world.people.chirag)).toBe(3000);
  expect((await stored(db, world.bookings.chiragUtsav)).status).toBe('checkedin');
});

test('a package change into a blocked room is refused', async ({ staff, world, db }) => {
  await db("INSERT INTO room_block (roomno, start_date, end_date, status, createdBy, updatedBy, createdAt, updatedAt) VALUES ('21A', ?, ?, 'active', 't', 't', NOW(), NOW())", [day(34), day(38)]);
  const page = await staff('utsavAdmin', list('confirmed'));
  await changeTo(page, world.people.hetal.name, 'Last Two Days');
  await page.locator('#cpModalRoomNo').fill('Room 21_A');
  await page.getByRole('button', { name: 'Change Package', exact: true }).click();
  await saw(page, 'is blocked during this Utsav');
  expect(await stored(db, world.bookings.hetalUtsav)).toMatchObject({ packageid: 1, roomno: null });
});

test('confirming a booking the member had cancelled reopens the charge', async ({ staff, world, db }) => {
  await db("UPDATE utsav_booking SET status = 'cancelled' WHERE bookingid = ?", [world.bookings.hetalUtsav]);
  await db("UPDATE transactions SET status = 'cancelled' WHERE bookingid = ?", [world.bookings.hetalUtsav]);
  const page = await staff('utsavAdmin', list('cancelled'));
  await expect(row(page, world.people.hetal.name).getByRole('button', { name: /Change Package/ })).toHaveCount(0);
  await setStatus(page, world.people.hetal.name, 'Confirmed');
  await expect.poll(() => stored(db, world.bookings.hetalUtsav)).toMatchObject({ status: 'confirmed', paid: 'pending' });
});

test('confirming a member-cancelled booking takes a seat again', async ({ staff, world, db }) => {
  test.fail(true, 'known: reinstating a cancelled Utsav booking takes no seat, so the Utsav can be oversold.');
  await db("UPDATE utsav_booking SET status = 'cancelled' WHERE bookingid = ?", [world.bookings.hetalUtsav]);
  await db('UPDATE utsav_db SET available_seats = 97 WHERE id = 1');
  const page = await staff('utsavAdmin', list('cancelled'));
  await setStatus(page, world.people.hetal.name, 'Confirmed');
  await saw(page, /updated/i);
  expect(await seats(db)).toBe(96);
});

test('the read-only role sees the list but has nothing to change with', async ({ staff, world }) => {
  const page = await staff('utsavAdminReadOnly', list('confirmed'));
  await expect(row(page, world.people.hetal.name)).toBeVisible();
  await expect(page.getByRole('button', { name: /Update Status|Change Package|System Room/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});

test('a lost login or a server that is down is reported, and nothing changes', async ({ staff, world, db, stack, allow }) => {
  allow({ server: /503|502|500/ });
  const page = await staff('utsavAdmin', list('confirmed'));
  await expect(row(page, world.people.hetal.name)).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/utsav/status' });
  await setStatus(page, world.people.hetal.name, 'Admin Cancelled');
  await saw(page, 'Failed to update status');
  await page.evaluate(() => sessionStorage.setItem('token', 'expired'));
  await stack.control('POST /network', { mode: 'up' });
  await setStatus(page, world.people.hetal.name, 'Admin Cancelled');
  await saw(page, /^Error: /);
  expect((await stored(db, world.bookings.hetalUtsav)).status).toBe('confirmed');
});
