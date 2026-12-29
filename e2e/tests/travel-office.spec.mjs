// The driver's list, travel credits, and the two old status pages that no menu links to.
import fs from 'node:fs';
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const DRIVER = '/admin/travel/fetchBookingsForDriver.html';
const CREDITS = '/admin/travel/travelCredits.html';
const LIST = '/admin/travel/fetchUpcomingBookings.html';
const DADAR = 'Dadar (Swaminarayan Temple)';
const RC = 'Research Centre';
const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);
const addTrip = (db, world, id, who, from, extra = {}) =>
  db(
    `INSERT INTO travel_db (bookingid, cardno, date, pickup_point, drop_point, type, luggage, total_people, comments, status, leaving_post_adhyayan, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, 'Regular', 'None', 1, ?, ?, 0, 'USER', NOW(), NOW())`,
    [id, world.people[who].cardno, day(world, extra.day ?? 0), from, extra.to ?? RC, extra.comments ?? null, extra.status ?? 'confirmed']
  );
async function openDriver(staff, stack, role = 'travelAdminDri', time = '10:00') {
  await stack.control('POST /clock', { at: time });
  delete stack.tokens[role];
  const page = await staff(role, DRIVER);
  delete stack.tokens[role];
  return page;
}
const coming = (page) => page.locator('#driverToRCBody tr');
const going = (page) => page.locator('#rcToDriverBody tr');

test("the driver sees today's confirmed trips in both directions, Dadar first", async ({ staff, stack, db, world }) => {
  await addTrip(db, world, 't1', 'asha', 'Airport Terminal 1');
  await addTrip(db, world, 't2', 'leela', 'Airoli');
  await addTrip(db, world, 't3', 'dev', 'Amar Mahal');
  await addTrip(db, world, 't4', 'kishor', 'Dadar (Pritam Hotel)');
  await addTrip(db, world, 't5', 'pooja', 'Other (enter location in comments)', { comments: 'Thane station' });
  await addTrip(db, world, 't6', 'raj', RC, { to: DADAR });
  await addTrip(db, world, 't7', 'nitin', DADAR, { status: 'waiting' });
  await addTrip(db, world, 't8', 'sam', DADAR, { day: 1 });
  const page = await openDriver(staff, stack);
  await expect(page.locator('#toRCHeader')).toHaveText('Travelling from Mumbai to Research Centre (5)');
  await expect(coming(page).locator('td:nth-child(4)')).toHaveText([DADAR.replace('Swaminarayan', 'Swami Narayan'), 'Amar Mahal', 'Airoli', 'Airport Terminal 1', 'Thane station']);
  await expect(coming(page).first().locator('td')).toHaveText([/\d{4}/, 'Kishor Shah', world.people.kishor.phone, /Dadar/]);
  await expect(page.locator('#fromRCHeader')).toHaveText('Travelling from Research Centre to Mumbai (1)');
  await expect(going(page)).toContainText(/Raj Vora[\s\S]*Dadar/);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  const lines = XLSX.utils.sheet_to_json(XLSX.read(fs.readFileSync(await download.path())).Sheets['Driver Report']);
  expect(lines).toHaveLength(6);
  expect(lines.find((r) => r.Mumukshu_Name === 'Pooja Sanghvi')).toMatchObject({ Travelling_From: 'Mumbai to Research Centre', 'Pickup/Dropoff_Point': 'Thane station' });
});

test("after 8 PM the driver's list shows tomorrow", async ({ staff, stack }) => {
  const page = await openDriver(staff, stack, 'travelAdmin', '20:30');
  await expect(page.locator('#toRCHeader')).toHaveText('Travelling from Mumbai to Research Centre (2)');
  await expect(coming(page)).toContainText(['Hetal Desai', 'Kishor Shah']);
  await expect(going(page)).toContainText(['Chirag Lodha']);
});

test('an empty day says so when downloaded', async ({ staff, stack }) => {
  const page = await openDriver(staff, stack);
  await expect(page.locator('#toRCHeader')).toHaveText('Travelling from Mumbai to Research Centre (0)');
  await page.getByRole('button', { name: 'Download Excel' }).click();
  await saw(page, 'No data available to download.');
});

test('pick-ups at every bus stop reach the driver', async ({ staff, stack, db, world }) => {
  test.fail(true, 'known: trips at Navi Mumbai Airport, Pritam Da Dhaba, Borivali and Mulund are missing from the driver list');
  const points = ['Navi Mumbai Airport', 'Dadar (Pritam Da Dhaba)', 'Borivali (Indraprasth Shopping Centre)', 'Mulund (Sarvoday Nagar)'];
  for (const [i, who] of ['asha', 'leela', 'dev', 'pooja'].entries()) await addTrip(db, world, `t${i}`, who, points[i]);
  const page = await openDriver(staff, stack);
  await expect(coming(page)).toHaveCount(4, { timeout: 2000 });
});

test('the driver login is turned away from the other travel pages', async ({ staff }) => {
  const page = await staff('travelAdminDri', LIST);
  await saw(page, /not authorized/);
  await page.waitForURL(/adminhome/);
});

// ---- Travel credits ----

const holders = (page) => page.locator('#travelCreditsTable tbody tr');
const ledger = (page) => page.locator('#modalLedgerTable tbody tr');
const csv = async (page, button) => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator(button).click()]);
  return { name: download.suggestedFilename(), text: fs.readFileSync(await download.path(), 'utf8') };
};
const cancelWithCredit = async (api, world) =>
  expect((await api('POST', '/admin/travel/booking/status', { bookingid: world.bookings.hetalTravel, status: 'admin cancelled', issueCredits: 'yes' }, 'travelAdmin')).status).toBe(200);

test('the credit page totals what members hold and finds anyone by name, card or phone', async ({ staff, world }) => {
  const page = await staff('travelAdmin', CREDITS);
  const { pooja } = world.people;
  await expect(page.locator('#metricActiveMembers')).toHaveText('1');
  await expect(page.locator('#metricTotalCredits')).toHaveText('₹900');
  await expect(holders(page)).toContainText(/1000000110[\s\S]*Pooja Sanghvi[\s\S]*Mumbai[\s\S]*₹900/);
  const search = async (text, count) => {
    await page.locator('#searchInput').fill(text);
    await page.locator('#searchBtn').click();
    await expect(page.locator('#resultCountLabel')).toHaveText(`Showing ${count} matching card(s)`);
  };
  await search('Shah', 2);
  await search(pooja.cardno, 1);
  await search(pooja.phone, 1);
  await page.locator('#searchInput').fill('a');
  await page.locator('#searchInput').press('Enter');
  await page.getByRole('button', { name: 'Active (> ₹0)' }).click();
  await expect(holders(page)).toHaveCount(1);
  await page.getByRole('button', { name: '₹0 History' }).click();
  await expect(holders(page).filter({ hasText: 'Pooja' })).toHaveCount(0);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.locator('#clearBtn').click();
  await expect(holders(page)).toHaveCount(1);
  await search('zzzz', 0);
  await expect(holders(page)).toHaveText('No members found.');
  await page.locator('#exportMainBtn').click();
  await saw(page, 'No data to export.');
});

test('the credit list downloads with card, name and balance', async ({ staff, world }) => {
  const page = await staff('travelAdmin', CREDITS);
  await expect(holders(page)).toContainText('Pooja Sanghvi');
  const file = await csv(page, '#exportMainBtn');
  expect(file.name).toMatch(/^travel_credits_active_\d{4}-\d{2}-\d{2}\.csv$/);
  expect(file.text).toContain('Sr No,Card No,Mumukshu Name,Mobile No,Center,Status,TRAVEL Credit Balance');
  expect(file.text).toContain(`1,"${world.people.pooja.cardno}","Pooja Sanghvi","${world.people.pooja.phone}","Mumbai","MUMUKSHU",900`);
});

test('a refund shows in the ledger with the trip behind it, and downloads', async ({ staff, api, world, context }) => {
  await cancelWithCredit(api, world);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('travelAdmin', CREDITS);
  await holders(page).filter({ hasText: 'Hetal Desai' }).getByRole('button', { name: 'View Ledger' }).click();
  await expect(page.locator('#modalMemberInfo')).toContainText(/Current Travel Balance\s*₹600/);
  await expect(ledger(page)).toHaveText([/\+ Added[\s\S]*\+ ₹600[\s\S]*₹600/]);
  await expect(page.locator('#modalLedgerNote')).toContainText('Total credits added: ₹600 | Total credits redeemed: ₹0 | Net remaining balance: ₹600');
  await ledger(page).getByTitle('Copy Booking ID').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(world.bookings.hetalTravel);
  await ledger(page).getByRole('link', { name: world.bookings.hetalTravel }).click();
  const detail = page.locator('#bookingDetailBody');
  await expect(detail).toContainText(`${DADAR} → ${RC}`);
  await expect(detail).toContainText('Credits Added: + ₹600');
  await expect(detail).toContainText('CANCELLED');
  await detail.getByRole('button', { name: 'Close' }).click();
  await expect(detail).toBeHidden();
  const file = await csv(page, '#exportLedgerBtn');
  expect(file.name).toMatch(new RegExp(`^travel_ledger_${world.people.hetal.cardno}_\\d{4}-\\d{2}-\\d{2}\\.csv$`));
  expect(file.text).toContain('"Hetal Desai"');
  expect(file.text).toContain(`"${world.bookings.hetalTravel}","-",Added,600,0,600,600`);
  expect(file.text).toContain('Net Remaining Balance,600');
  await page.keyboard.press('Escape');
  await expect(page.locator('#ledgerModal')).toBeHidden();
});

async function fare(db, api, world, charges, who = 'pooja') {
  await addTrip(db, world, 'trip-fare', who, 'Amar Mahal', { day: 2, status: 'awaiting confirmation' });
  expect((await api('POST', '/admin/travel/booking/status', { bookingid: 'trip-fare', status: 'proceed for payment', charges }, 'travelAdmin')).status).toBe(200);
}

test('a member who has spent their refund is still listed, with where it went', async ({ staff, api, db, world }) => {
  await cancelWithCredit(api, world);
  await fare(db, api, world, 600, 'hetal');
  const page = await staff('travelAdmin', CREDITS);
  await expect(page.locator('#metricActiveMembers')).toHaveText('1');
  await page.getByRole('button', { name: '₹0 History' }).click();
  await expect(holders(page)).toContainText(/Hetal Desai[\s\S]*₹0/);
  await holders(page).getByRole('button', { name: 'View Ledger' }).click();
  await expect(ledger(page)).toHaveText([/\+ Added[\s\S]*₹600/, /- Used[\s\S]*- ₹600[\s\S]*₹0/]);
  await ledger(page).getByRole('link', { name: 'trip-fare' }).click();
  await expect(page.locator('#bookingDetailBody')).toContainText(/Credits Redeemed: ₹600[\s\S]*Total Booking Value:\s*₹600/);
  await page.locator('#bookingDetailModal').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#bookingDetailModal')).toBeHidden();
  await page.locator('#ledgerModal').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#ledgerModal')).toBeHidden();
});

test('credit used on a fare that is still partly unpaid is in the ledger', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: credit used on a partly unpaid fare disappears from the balance but is not in the ledger');
  await fare(db, api, world, 1200);
  const page = await staff('travelAdmin', CREDITS);
  await page.getByPlaceholder(/Search by Card No/).fill(world.people.pooja.cardno);
  await page.getByRole('button', { name: 'Search' }).click();
  await holders(page).filter({ hasText: 'Pooja' }).getByRole('button', { name: 'View Ledger' }).click();
  await expect(ledger(page)).toContainText('- ₹900', { timeout: 3000 });
});

test('a member with no history, and a lost connection, are both said plainly', async ({ staff, stack }) => {
  const page = await staff('travelAdmin', CREDITS);
  await holders(page).getByRole('button', { name: 'View Ledger' }).click();
  await expect(ledger(page)).toHaveText('No travel credit transactions recorded for this card.');
  await page.locator('#exportLedgerBtn').click();
  await saw(page, 'No transactions to export.');
  await page.locator('#ledgerModal .ledger-modal-close').click();
  await stack.control('POST /network', { mode: 'down', match: '/travel/credits' });
  await holders(page).getByRole('button', { name: 'View Ledger' }).click();
  await expect(ledger(page)).toContainText('Failed to load transaction history');
  await page.locator('#ledgerModal .ledger-modal-close').click();
  await page.locator('#searchBtn').click();
  await expect(holders(page)).toContainText('Failed to load travel credits');
});

test('a name on the trip list opens that member\'s credit ledger', async ({ staff, api, stack, world }) => {
  await cancelWithCredit(api, world);
  const page = await staff('travelAdmin', LIST);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  const modal = page.locator('#travelCreditModal');
  const name = (who) => page.locator('#upcomingBookings').getByRole('link', { name: who });
  await name('Hetal Desai').click();
  await expect(modal).toContainText('₹600');
  await expect(modal.locator('#creditModalLedgerBody tr')).toHaveText([/\+ Added[\s\S]*\+ ₹600/]);
  await expect(modal).toContainText('Total credits added: ₹600');
  await modal.getByRole('button').click();
  await expect(modal).toBeHidden();
  await name('Kishor Shah').click();
  await expect(modal).toContainText('No travel credit transactions recorded');
  await modal.getByRole('button').click();
  await stack.control('POST /network', { mode: 'down', match: '/travel/credits' });
  await name('Dev Mehta').click();
  await expect(modal).toContainText('Failed to load travel credit ledger');
});

test('only travel and super admins can read travel credits', async ({ api, world, watched }) => {
  for (const role of ['travelAdminDri', 'roomAdmin']) {
    expect((await api('GET', '/admin/travel/credits', null, role)).status).toBe(401);
    expect((await api('GET', `/admin/travel/credits/history?cardno=${world.people.pooja.cardno}`, null, role)).status).toBe(401);
  }
  expect((await api('GET', '/admin/travel/credits', null, 'admin')).status).toBe(200);
});

// ---- The two old pages ----

test('the old status page asks for payment and goes back to the list', async ({ staff, db, world }) => {
  const id = world.bookings.devTravel;
  const page = await staff('travelAdmin', `/admin/travel/updateBookingStatus.html?bookingIdParam=${id}`);
  await page.getByLabel('New Status:').selectOption('confirmed');
  await expect(page.getByLabel('Charges:')).toBeDisabled();
  await page.getByLabel('New Status:').selectOption('proceed for payment');
  await page.getByLabel('Charges:').fill('350');
  await page.getByRole('button', { name: /update/i }).click();
  await saw(page, 'Update successful');
  await page.waitForURL(/fetchUpcomingBookings/);
  expect(await db('SELECT amount, status FROM transactions WHERE bookingid = ?', [id])).toEqual([{ amount: 350, status: 'pending' }]);
});

test('the old status page shows a refusal', async ({ staff, stack }) => {
  const page = await staff('travelAdmin', '/admin/travel/updateBookingStatus.html?bookingIdParam=no-such-booking');
  await page.getByLabel('New Status:').selectOption('confirmed');
  await page.getByRole('button', { name: /update/i }).click();
  await saw(page, 'Error: Booking not found');
  await page.waitForURL(/fetchUpcomingBookings/);
  await page.goto(`${stack.panel}/admin/travel/updateBookingStatus.html?bookingIdParam=x`);
  await stack.control('POST /network', { mode: 'down', match: '/travel/booking/status' });
  page.dialogs.length = 0;
  await page.getByLabel('New Status:').selectOption('confirmed');
  await page.getByRole('button', { name: /update/i }).click();
  await saw(page, /fetch/i);
});

test('the old payment page cancels a travel charge', async ({ staff, db, world }) => {
  test.fail(true, 'known: the old payment page always fails, because the server looks for a column that does not exist');
  const page = await staff('travelAdmin', '/admin/travel/updateTransactionStatus.html');
  await page.getByLabel('Card Number:').fill(world.people.hetal.cardno);
  await page.getByLabel('Booking ID:').fill(world.bookings.hetalTravel);
  await page.getByLabel('Type:').fill('travel');
  await page.getByLabel('Status:').selectOption('admin cancelled');
  await page.getByRole('button', { name: 'Update Status' }).click();
  await expect(page.locator('#message')).toHaveText('Update successful', { timeout: 2000 });
  expect((await db('SELECT status FROM transactions WHERE bookingid = ?', [world.bookings.hetalTravel]))[0].status).toBe('credited');
});

test('the old payment page says when the booking cannot be found', async ({ staff }) => {
  const page = await staff('travelAdmin', '/admin/travel/updateTransactionStatus.html');
  await page.getByLabel('Card Number:').fill('0000000000');
  await page.getByLabel('Booking ID:').fill('no-such-booking');
  await page.getByLabel('Type:').fill('travel');
  await page.getByLabel('Status:').selectOption('cancelled');
  await page.getByRole('button', { name: 'Update Status' }).click();
  await expect(page.locator('#message')).toHaveText('Error updating transaction status');
});
