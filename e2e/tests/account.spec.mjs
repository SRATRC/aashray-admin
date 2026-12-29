// Money reports: completed, pending, credited and credit-used transactions, settlement files and credit balances.
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const DAY = '2020-03-10';
const AT = '2020-03-10 06:00:00';

const excel = (rows) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Sheet1');
  return { name: 'file.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
};

async function download(page, button = 'Download Excel') {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button }).click()]);
  const book = XLSX.readFile(await file.path());
  const sheet = (name = book.SheetNames[0]) => XLSX.utils.sheet_to_json(book.Sheets[name]);
  return { name: file.suggestedFilename(), book, sheet };
}

async function between(page, from, to = from) {
  await page.getByLabel('From:').fill(from);
  await page.getByLabel('To:').fill(to);
  await page.locator('#filterBtn').click();
}

const rows = (page) => page.locator('#transactionsTable tbody tr');
const row = (page, text) => rows(page).filter({ hasText: text });

let number = 800000;
const money = (db, cardno, bookingid, category, amount, status, more = {}) =>
  db(`INSERT INTO transactions (id, cardno, bookingid, category, amount, discount, description, razorpay_order_id, status, updatedBy, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'e2e', ?, ?)`,
    [++number, cardno, bookingid, category, amount, more.discount ?? 0, more.description ?? null, more.order ?? null, status, more.at ?? AT, more.updated ?? more.at ?? AT]);

const bookingOf = async (db, table, cardno) => (await db(`SELECT bookingid FROM ${table} WHERE cardno = ? LIMIT 1`, [cardno]))[0].bookingid;

test('the accounts menu leads to every report', async ({ staff }) => {
  const page = await staff('accountsAdmin', '/admin/account/index.html');
  const reports = {
    'Completed Transaction Report': 'voucherCreation', 'Pending Transaction Report': 'pendingTransaction',
    'Credited Transaction Report': 'creditTransaction', 'Credits Used Report': 'debitTransaction', 'Settlement Report': 'settlementReport',
    'Settlement Reconciliation': 'settlementRecon', 'Settlement BreakDown Report': 'settlementBreakdown', 'Mumukshu Credits Report': 'creditsReport'
  };
  for (const [link, file] of Object.entries(reports)) {
    await page.goto(`${new URL(page.url()).origin}/admin/account/index.html`);
    await page.getByRole('link', { name: link }).click();
    await page.waitForURL(`**/account/${file}.html`);
    await page.waitForLoadState('networkidle');
  }
});

test('completed money is listed by category, event and day, and downloads with the same amounts', async ({ staff, world, db }) => {
  const { hetal, dev } = world.people;
  const room = await bookingOf(db, 'room_booking', hetal.cardno);
  await db('UPDATE transactions SET createdAt = ? WHERE bookingid = ?', [AT, room]);
  const adhyayan = await bookingOf(db, 'shibir_booking_db', hetal.cardno);
  await db("UPDATE transactions SET createdAt = ? WHERE bookingid = ? AND category = 'adhyayan'", [AT, adhyayan]);
  const utsav = await bookingOf(db, 'utsav_booking', hetal.cardno);
  await db("UPDATE transactions SET createdAt = ? WHERE bookingid = ? AND category = 'utsav'", [AT, utsav]);
  await money(db, dev.cardno, 'meal-1', 'lunch', 120, 'cash completed');
  await money(db, dev.cardno, 'meal-night', 'dinner', 120, 'completed', { at: '2020-03-09 20:00:00' });
  await money(db, dev.cardno, 'meal-next', 'dinner', 120, 'completed', { at: '2020-03-10 19:00:00' });
  await money(db, dev.cardno, 'meal-open', 'dinner', 120, 'cash pending');
  const [stay] = await db('SELECT nights FROM room_booking WHERE bookingid = ?', [room]);

  const page = await staff('accountsAdminPra', '/admin/account/voucherCreation.html');
  await between(page, DAY);
  await expect(rows(page)).toHaveCount(5);
  await expect(row(page, 'meal-night')).toHaveCount(1);
  await expect(row(page, room).locator('td').nth(3)).toHaveText(String(stay.nights));
  await expect(row(page, room).locator('td').nth(6)).toHaveText('2100');
  await expect(row(page, room).locator('td').nth(12)).toHaveText(hetal.name);

  await page.getByLabel('Food (breakfast, lunch, dinner)').check();
  await expect(rows(page)).toHaveCount(2);
  await page.getByLabel('Room').check();
  await expect(rows(page)).toHaveCount(1);
  await page.getByLabel('Flat').check();
  await expect(rows(page)).toHaveText('No transactions found.');
  await page.getByLabel('Travel').check();
  await expect(rows(page)).toHaveText('No transactions found.');

  await page.getByLabel('Adhyayan').check();
  await expect(rows(page)).toHaveCount(1);
  await page.locator('#adhyayanDropdown').selectOption({ label: 'Bhakti Rahasya Adhyayan' });
  await expect(rows(page)).toHaveText('No transactions found.');
  await page.locator('#adhyayanDropdown').selectOption({ label: 'Atma Siddhi Adhyayan' });
  await expect(row(page, adhyayan)).toContainText('500');
  await page.getByLabel('Utsav').check();
  await expect(page.locator('#adhyayanDropdown')).toBeHidden();
  await page.locator('#utsavDropdown').selectOption({ label: 'Guru Purnima Utsav' });
  await expect(row(page, utsav)).toContainText('4000');
  const file = await download(page);
  expect(file.name).toBe('10032020_10032020_utsav_Guru_Purnima_Utsav.xlsx');
  expect(file.sheet('Completed Transactions')).toEqual([expect.objectContaining({ bookingid: utsav, amount: 4000, bookedFor_issuedto: hetal.name })]);

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(rows(page)).toHaveText('Select date range to view transactions.');
  await expect(page.getByLabel('All')).toBeChecked();
  await page.locator('#filterBtn').click();
  await saw(page, 'Please select both start and end date.');
});

test('pending money lists only what is still owed for the chosen days, with search and download', async ({ staff, world, db, stack }) => {
  const { dev, sam } = world.people;
  await money(db, dev.cardno, 'owed-cash', 'breakfast', 60, 'cash pending');
  await money(db, sam.cardno, 'owed-online', 'travel', 700, 'pending');
  await money(db, dev.cardno, 'paid', 'lunch', 120, 'completed');
  await money(db, dev.cardno, 'gone', 'lunch', 120, 'admin cancelled');

  const page = await staff('accountsAdmin', '/admin/account/pendingTransaction.html');
  await between(page, DAY);
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, 'owed-online').locator('td').nth(6)).toHaveText('700');
  await page.getByPlaceholder('Search...').fill('owed-cash');
  await expect(row(page, 'owed-online')).toBeHidden();
  await expect(row(page, 'owed-cash')).toContainText(dev.name);
  const file = await download(page);
  expect(file.name).toBe('pending_transactions.xlsx');
  expect(file.sheet().map((r) => [r.bookingid, r.amount, r.status]).sort()).toEqual([['owed-cash', 60, 'cash pending'], ['owed-online', 700, 'pending']]);

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(rows(page)).toHaveText('Select date range to view transactions.');
  await page.locator('#filterBtn').click();
  await saw(page, 'Please select both start and end date.');
  await stack.control('POST /network', { mode: 'down', match: 'fetchpending' });
  await between(page, DAY);
  await expect(rows(page)).toHaveText('Error loading data.');
});

test('an expired sign-in is not shown as "no transactions"', async ({ staff }) => {
  test.fail(true, 'known: with an expired sign-in the money reports say there are no transactions');
  const page = await staff('accountsAdmin', '/admin/account/pendingTransaction.html');
  await expect(rows(page).first()).toContainText(/\S/);
  await page.evaluate(() => sessionStorage.setItem('token', 'a.b.c'));
  await Promise.all([page.waitForResponse(/fetchpending/), between(page, DAY)]);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).not.toContainText('No transactions found', { timeout: 2000 });
});

test('money given back as credit is listed on the day it was given back', async ({ staff, world, db }) => {
  const { dev } = world.people;
  await money(db, dev.cardno, 'returned', 'travel', 700, 'credited', { at: '2020-01-05 06:00:00', updated: AT, description: 'credits added: 700' });
  await money(db, dev.cardno, 'paid', 'travel', 600, 'completed');
  const page = await staff('accountsAdmin', '/admin/account/creditTransaction.html');
  await between(page, DAY);
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, 'returned')).toContainText('credits added: 700');
  await page.getByPlaceholder('Search...').fill('zzz');
  await expect(row(page, 'returned')).toBeHidden();
  const file = await download(page);
  expect(file.name).toBe('credited_transactions.xlsx');
  expect(file.sheet()).toEqual([expect.objectContaining({ bookingid: 'returned', amount: 700 })]);
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(rows(page)).toHaveText('Select date range to view transactions.');
  await page.locator('#filterBtn').click();
  await saw(page, 'Please select both start and end date.');
  await between(page, '2020-01-05');
  await expect(rows(page)).toContainText('No transactions found');
});

test('credit spent on a booking is listed with what was used and what is left', async ({ staff, world, db }) => {
  const { pooja } = world.people;
  await money(db, pooja.cardno, 'stay-on-credit', 'room', 300, 'completed', { discount: 800, description: 'credits used: 800' });
  await money(db, pooja.cardno, 'paid-in-full', 'travel', 600, 'completed');
  await money(db, pooja.cardno, 'returned', 'travel', 600, 'credited', { description: 'credits added: 600' });
  const page = await staff('accountsAdmin', '/admin/account/debitTransaction.html');
  await between(page, DAY);
  await expect(rows(page)).toHaveCount(1);
  const cells = row(page, 'stay-on-credit').locator('td');
  await expect(cells.nth(6)).toHaveText('300');
  await expect(cells.nth(7)).toHaveText('800');
  await expect(cells.nth(8)).toHaveText('5000');
  const file = await download(page);
  expect(file.sheet()).toEqual([expect.objectContaining({ bookingid: 'stay-on-credit', discount: 800, credits_remaining: '5000' })]);
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.locator('#filterBtn').click();
  await saw(page, 'Please select both start and end date.');
});

test('credit left after paying for a meal shows the food credit', async ({ staff, world, db }) => {
  test.fail(true, 'known: "Credits Remaining" shows 0 for meals and flats although the member still has credit');
  const { pooja } = world.people;
  await money(db, pooja.cardno, 'meal-on-credit', 'lunch', 0, 'completed', { discount: 120, description: 'credits used: 120' });
  const page = await staff('accountsAdmin', '/admin/account/debitTransaction.html');
  await between(page, DAY);
  await expect(row(page, 'meal-on-credit').locator('td').nth(8)).toHaveText('600', { timeout: 2000 });
});

const settlement = (id, created_at, amount = 2000) => ({ id, amount, status: 'processed', fees: 30, tax: 5, utr: `UTR-${id}`, created_at });
const stored = (db) => db("SELECT id, amount, status, utr, DATE_FORMAT(cerated_at, '%Y-%m-%d %H:%i:%s') AS at FROM razorpay_settlement WHERE id LIKE 'setl_t%' ORDER BY id");

test('accounts upload a settlement file once, and repeats are ignored', async ({ staff, db }) => {
  const page = await staff('accountsAdmin', '/admin/account/settlementReport.html');
  await page.getByRole('button', { name: 'Preview' }).click();
  await saw(page, 'Please select an Excel file');
  await page.getByRole('button', { name: 'Upload to DB' }).click();
  await saw(page, 'Select a file first');

  await page.locator('#excelFile').setInputFiles(excel([settlement('setl_t1', '10/03/2020 23:30:00'), settlement('setl_t2', '2020-03-10')]));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#tableContainer').getByRole('row', { name: /setl_t1/ })).toContainText('UTR-setl_t1');
  await page.getByRole('button', { name: 'Upload to DB' }).click();
  await saw(page, /1 new record\(s\) inserted\. 0 duplicate/);

  await page.locator('#excelFile').setInputFiles(excel([settlement('setl_t1', '10/03/2020 23:30:00', 9), settlement('setl_t3', '11/03/2020 00:10:00')]));
  await page.getByRole('button', { name: 'Upload to DB' }).click();
  await saw(page, /1 new record\(s\) inserted\. 1 duplicate/);
  await page.getByRole('button', { name: 'Upload to DB' }).click();
  await saw(page, 'No new rows to insert. All IDs were duplicates.');
  expect(await stored(db)).toEqual([
    { id: 'setl_t1', amount: 2000, status: 'processed', utr: 'UTR-setl_t1', at: '2020-03-10 23:30:00' },
    { id: 'setl_t3', amount: 2000, status: 'processed', utr: 'UTR-setl_t3', at: '2020-03-11 00:10:00' }
  ]);

  await page.locator('#excelFile').setInputFiles(excel([settlement('setl_t4', '2020-03-10')]));
  await page.getByRole('button', { name: 'Upload to DB' }).click();
  await saw(page, 'Upload failed: No valid rows found with correct date format.');
  await page.locator('#excelFile').setInputFiles(excel([]));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#tableContainer')).toHaveText('No data found.');
});

test('accounts upload the reconciliation file, and a second upload corrects rather than doubles', async ({ staff, db, stack }) => {
  const line = (order, payment, fee, more) => ({
    order_id: order, entity_id: payment, settled_at: '10/03/2020 12:00:00', amount: '1,400', 'fee (exclusive tax)': fee, tax: 4, credit: 1374, settlement_id: 'setl_t1', settlement_utr: 'UTR-T1', ...more
  });
  const page = await staff('accountsAdmin', '/admin/account/settlementRecon.html');
  await page.getByRole('button', { name: 'Preview' }).click();
  await saw(page, 'Please select an Excel file');
  await page.getByRole('button', { name: 'Update Transactions DB' }).click();
  await saw(page, 'Select a file first');
  const file = excel([line('order_t1', 'pay_t1', 22), line('order_t2', '', 10), line('order_t3', 'pay_t3', 10, { settled_at: 'yesterday' })]);
  await page.locator('#excelFile').setInputFiles(file);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#tableContainer').getByRole('row', { name: /order_t1/ })).toContainText('1,400');
  await page.getByRole('button', { name: 'Update Transactions DB' }).click();
  await saw(page, /1 record\(s\) inserted or updated\. 2 skipped/);

  await page.locator('#excelFile').setInputFiles(excel([line('order_t1', 'pay_t1', 25)]));
  await page.getByRole('button', { name: 'Update Transactions DB' }).click();
  await saw(page, /1 record\(s\) inserted or updated\. 0 skipped/);
  expect(await db("SELECT order_id, amount, fees, tax, credit_amount, settlement_id FROM razorpay_settlement_recon WHERE order_id LIKE 'order_t%'"))
    .toEqual([{ order_id: 'order_t1', amount: 1400, fees: 25, tax: 4, credit_amount: 1374, settlement_id: 'setl_t1' }]);

  await stack.control('POST /network', { mode: 'down', match: 'updateset' });
  await page.getByRole('button', { name: 'Update Transactions DB' }).click();
  await saw(page, /Upload failed/);
  await page.locator('#excelFile').setInputFiles(excel([]));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#tableContainer')).toHaveText('No data found.');
});

// One bank transfer: an app order with two bookings, and a payment that came in outside the app.
async function bankTransfer(db, world) {
  const { dev, asha } = world.people;
  await db("INSERT INTO razorpay_settlement (id, amount, status, fees, tax, utr, cerated_at, createdAt, updatedAt) VALUES ('setl_t1', 2300, 'processed', 0, 0, 'UTR-T1', ?, NOW(), NOW())", [AT]);
  for (const [order, payment, fees, tax, credit] of [['order_app', 'pay_a', 20, 4, 1776], ['order_out', 'pay_o', 10, 2, 488]]) {
    await db(`INSERT INTO razorpay_settlement_recon (order_id, payment_id, amount, fees, tax, credit_amount, settlement_id, settled_at, settlement_utr, createdAt, updatedAt)
      VALUES (?, ?, 0, ?, ?, ?, 'setl_t1', ?, 'UTR-T1', NOW(), NOW())`, [order, payment, fees, tax, credit, AT]);
  }
  await money(db, dev.cardno, 'app-1', 'travel', 1000, 'completed', { order: 'order_app', discount: 100 });
  await money(db, dev.cardno, 'app-2', 'lunch', 800, 'completed', { order: 'order_app' });
  const paid = { account_id: 'acc_1', payload: { payment: { entity: { amount: 50000, contact: `+91${asha.phone}`, description: 'Books', notes: {} } } } };
  await db("INSERT INTO razorpay_webhook (payment_id, order_id, status, json, createdAt, updatedAt) VALUES ('pay_o', 'order_out', 'captured', ?, NOW(), NOW())", [JSON.stringify(paid)]);
}

async function breakdown(staff) {
  const page = await staff('accountsAdminPra', '/admin/account/settlementBreakdown.html');
  await between(page, DAY);
  return page;
}

test('a bank transfer opens into its orders and their bookings, with matching totals', async ({ staff, world, db }) => {
  await bankTransfer(db, world);
  const page = await breakdown(staff);
  const line = page.locator('#settlementList > tbody > tr').filter({ has: page.getByRole('link', { name: 'setl_t1' }) });
  await expect(line.locator('> td')).toHaveText(['1', 'setl_t1', '2300', 'processed', '30', '6', 'UTR-T1', /2020/]);
  await page.getByRole('link', { name: 'setl_t1' }).click();
  const app = page.getByRole('row', { name: /^order_app/ });
  await expect(app.getByRole('cell')).toHaveText(['order_app', '2', '1800.00', '100.00', '20.00', '4.00', '1776.00', 'Aashray App Transaction']);
  await expect(page.getByRole('row', { name: /^order_out/ }).getByRole('cell'))
    .toHaveText(['order_out', '1', '500.00', '0.00', '10.00', '2.00', '488.00', 'Satshrut Transaction']);

  await app.getByRole('link', { name: '2' }).click();
  await expect(page.getByRole('heading', { name: 'Transaction Details for order_app' })).toBeVisible();
  await expect(page.getByRole('row', { name: /^app-1/ })).toContainText('1000');
  await expect(page.getByRole('row', { name: /^app-2/ })).toContainText(world.people.dev.name);
  await app.getByRole('link', { name: '2' }).click();
  await expect(page.getByRole('row', { name: /^app-1/ })).toHaveCount(0);
  await page.getByRole('row', { name: /^order_out/ }).getByRole('link', { name: '1' }).click();
  await expect(page.getByRole('row', { name: /^acc_1/ })).toContainText(world.people.asha.name);
  await page.getByRole('link', { name: 'setl_t1' }).click();
  await expect(page.getByRole('row', { name: /^order_app/ })).toHaveCount(0);
});

test('the bank transfer downloads carry the same numbers', async ({ staff, world, db, stack }) => {
  await bankTransfer(db, world);
  const page = await breakdown(staff);
  await expect(page.getByRole('link', { name: 'setl_t1' })).toBeVisible();
  const short = await download(page);
  expect(short.name).toBe('SettlementBreakdown.xlsx');
  expect(short.sheet()).toEqual([expect.objectContaining({ id: 'setl_t1', amount: 2300, fees: 30, tax: 6, utr: 'UTR-T1' })]);

  const full = await download(page, 'Export Full Report');
  expect(full.name).toBe('SettlementFullReport.xlsx');
  expect(full.book.SheetNames).toEqual(['SettlementReport', 'TransactionSummary', 'DetailedTransactions']);
  expect(full.sheet('SettlementReport')[0]).toMatchObject({ Amount: 2300, Fees: 30, Tax: 6, Utr: 'UTR-T1' });
  expect(full.sheet('TransactionSummary').map((r) => [r['Total Amount'], r.Discount, r['No of Transactions']]).sort()).toEqual([[1800, 100, 2], [500, 0, 1]].sort());
  expect(full.sheet('DetailedTransactions').map((r) => r['Booking ID'])).toEqual(expect.arrayContaining(['app-1', 'app-2']));

  await stack.control('POST /network', { mode: 'down', match: 'fetchTransactions' });
  await page.getByRole('link', { name: 'setl_t1' }).click();
  await saw(page, 'Unable to load transaction details.');
  await page.getByRole('button', { name: 'Export Full Report' }).click();
  await saw(page, 'Error exporting full report');
});

test('the full settlement download fills in when each transfer arrived', async ({ staff, world, db }) => {
  test.fail(true, 'known: the "Created At" column of the full settlement report is always empty');
  await bankTransfer(db, world);
  const page = await breakdown(staff);
  await expect(page.getByRole('link', { name: 'setl_t1' })).toBeVisible();
  const full = await download(page, 'Export Full Report');
  expect(String(full.sheet('SettlementReport')[0]['Created At'])).toContain('2020');
});

test('the settlement breakdown opens quietly and handles empty, cleared and missing dates', async ({ staff }) => {
  const page = await staff('accountsAdmin', '/admin/account/settlementBreakdown.html');
  await expect(page.locator('#settlementList')).toContainText('Select date range');
  await between(page, '2019-01-01');
  await expect(page.locator('#settlementList')).toContainText('No data available');
  await page.getByRole('button', { name: 'Export Full Report' }).click();
  await saw(page, 'No settlements to export');
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.getByRole('button', { name: 'Export Full Report' }).click();
  await saw(page, 'Please select date range');
  await page.locator('#filterBtn').click();
  await saw(page, 'Please select both start and end date.');
});

test('the settlement breakdown does not complain before anything is chosen', async ({ staff }) => {
  test.fail(true, 'known: the settlement breakdown shows "Please select both start and end date" every time it opens');
  const page = await staff('accountsAdmin', '/admin/account/settlementBreakdown.html');
  await page.waitForLoadState('load');
  expect(page.dialogs).toEqual([]);
});

test('the credits report shows every balance, its history and a download', async ({ staff, world, db }) => {
  const { pooja, dev } = world.people;
  await money(db, pooja.cardno, 'gave', 'travel', 700, 'credited', { description: 'credits added: 700' });
  await money(db, pooja.cardno, 'used', 'travel', 100, 'completed', { discount: 300, description: 'credits used: 300' });
  const page = await staff('accountsAdmin', '/admin/account/creditsReport.html');
  const line = page.locator('#creditsTable tbody tr').filter({ hasText: pooja.cardno });
  await expect(line.locator('td').nth(3)).toHaveText('5000');
  await expect(line.locator('td').nth(5)).toHaveText('900');
  await expect(page.locator('#creditsTable')).not.toContainText(dev.cardno);
  await line.locator('[data-category="travel"]').click();
  await expect(page.getByRole('row', { name: /^gave/ })).toContainText('CREDITED');
  await expect(page.getByRole('row', { name: /^used/ }).getByRole('cell')).toHaveText(['used', '', '100', '300', /2020/, /^-?\d+$/, 'USED']);
  await expect(page.getByRole('row', { name: /^Total/ })).toContainText('400');
  await line.locator('[data-category="utsav"]').click();
  await expect(page.getByText('No credit/debit transactions found.')).toBeVisible();
  await expect(page.getByRole('row', { name: /^gave/ })).toHaveCount(0);

  await page.getByPlaceholder('Search...').fill(pooja.name);
  await expect(line).toBeVisible();
  await page.getByPlaceholder('Search...').fill('zzz');
  await expect(line).toBeHidden();
});

test('the credits report says when there is nothing, or it cannot load', async ({ staff, db, stack }) => {
  const page = await staff('accountsAdmin', null);
  await db('UPDATE card_db SET credits = NULL');
  await page.goto(`${stack.panel}/admin/account/creditsReport.html`);
  await expect(page.locator('#creditsTable tbody')).toHaveText('No records found.');
  await stack.control('POST /network', { mode: 'down', match: '/accounts/credits' });
  await page.reload();
  await expect(page.locator('#creditsTable tbody')).toHaveText('Error loading data.');
});

test('only accounts staff can read money records or upload settlement files', async ({ api, watched }) => { // asking for watched gives this page-less test a fresh backend
  const paths = ['fetchpending', 'fetchcompleted', 'fetchcredit', 'fetchdebit', 'fetchset', 'fetchTransactions/setl_e2e1', 'fetchTransactions/payment/x', 'credits'];
  for (const role of ['foodAdmin', 'officeAdmin', 'cardAdmin']) {
    for (const path of paths.filter((p) => p !== 'fetchcredit' && p !== 'fetchdebit')) {
      expect((await api('GET', `/admin/accounts/${path}`, null, role)).status, `${role} ${path}`).toBe(401);
    }
    for (const path of ['setrep', 'updateset']) expect((await api('POST', `/admin/accounts/${path}`, {}, role)).status, `${role} ${path}`).toBe(401);
  }
  expect((await api('GET', '/admin/accounts/fetchpending')).status).toBe(401);
});
