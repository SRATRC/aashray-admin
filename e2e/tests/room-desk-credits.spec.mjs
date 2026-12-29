// Room Credit Management: who holds credit, searching, each card's ledger and the CSV downloads.
import fs from 'node:fs';
import { test, expect } from '../test.mjs';

const PAGE = '/admin/room/roomCredits.html';
const day = (n) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const rows = (page) => page.locator('#roomCreditsTable tbody tr:visible');
const names = (page) => rows(page).locator('td:nth-child(3)');
const count = (page) => page.locator('#resultCountLabel');
const ledger = (page) => page.locator('#ledgerModal');
const lines = (page) => page.locator('#modalLedgerTable tbody tr');
const detail = (page) => page.locator('#bookingDetailModal');
const openLedger = (page, name) => rows(page).filter({ hasText: name }).getByRole('button', { name: 'View Ledger' }).click();
const setCredit = (db, cardno, room) => db('UPDATE card_db SET credits = ? WHERE cardno = ?', [JSON.stringify({ room }), cardno]);
const book = (api, cardno, from, to) =>
  api('POST', '/admin/stay/bookForMumukshu', { cardno, checkin_date: day(from), checkout_date: day(to), room_type: 'nac' }, 'roomAdmin');

/** Hetal's paid stay is cancelled (₹2,100 back), Dev spends ₹1,400 to the last rupee. */
async function history(api, db, world) {
  await api('PUT', `/admin/bookings/cancel/room/${world.bookings.hetalStay}`, null, 'roomAdmin');
  await setCredit(db, world.people.dev.cardno, 1400);
  await book(api, world.people.dev.cardno, 1, 3);
}

async function download(page, button) {
  const saved = page.waitForEvent('download');
  await button.click();
  const file = await saved;
  return { name: file.suggestedFilename(), lines: fs.readFileSync(await file.path(), 'utf8').replace(/^\uFEFF/, '').split('\r\n') };
}

test('from the room menu, staff see who holds credit and how much in all', async ({ staff, world, db, api }) => {
  const { pooja, hetal, dev, tricky } = world.people;
  await history(api, db, world);
  await setCredit(db, tricky.cardno, 250);
  const page = await staff('roomAdmin', '/admin/room/index.html');
  await page.getByRole('link', { name: 'Room Credit Management' }).click();

  await expect(page.locator('#metricActiveMembers')).toHaveText('3');
  await expect(page.locator('#metricTotalCredits')).toHaveText('₹7,350');
  await expect(count(page)).toHaveText('Showing 4 members (3 with active balance)');
  await expect(names(page)).toHaveText([dev.name, hetal.name, tricky.name, pooja.name]);
  await expect(rows(page).filter({ hasText: pooja.name })).toContainText('₹5,000');
  await expect(rows(page).locator('td b')).toHaveCount(0);

  await page.locator('#roomCreditsTable thead th', { hasText: 'Room Credit Balance' }).click();
  await expect(names(page)).toHaveText([dev.name, tricky.name, hetal.name, pooja.name]);

  await page.getByRole('button', { name: /^Active/ }).click();
  await expect(names(page)).toHaveText([hetal.name, tricky.name, pooja.name]);
  await page.getByRole('button', { name: /History/ }).click();
  await expect(names(page)).toHaveText([dev.name]);
  await expect(count(page)).toContainText('Showing 1 members');
  await page.getByRole('button', { name: /^All/ }).click();
  await expect(rows(page)).toHaveCount(4);
});

test('any card can be found by name, mobile number or card number', async ({ staff, world }) => {
  const { asha, pooja } = world.people;
  const page = await staff('roomAdmin', PAGE);
  const box = page.getByPlaceholder('Search by Card No, Mobile, or Member Name...');
  await expect(names(page)).toHaveText([pooja.name]);

  await box.fill('mehta');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(count(page)).toHaveText('Showing 2 matching card(s)');
  await expect(names(page)).toHaveText([asha.name, 'Dev Mehta']);
  await expect(page.locator('#summaryCardsContainer')).toBeHidden();

  for (const term of [`91${asha.phone}`, asha.cardno]) {
    await box.fill(term);
    await box.press('Enter');
    await expect(names(page)).toHaveText([asha.name]);
  }
  await box.fill('%');
  await box.press('Enter');
  await expect(rows(page)).toHaveText('No members found.');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(box).toHaveValue('');
  await expect(names(page)).toHaveText([pooja.name]);
});

test('the list downloads as CSV, showing only what is on screen', async ({ staff, world, db, api }) => {
  const { tricky } = world.people;
  await history(api, db, world);
  await setCredit(db, tricky.cardno, 250);
  const page = await staff('roomAdmin', PAGE);
  await page.getByRole('button', { name: /^Active/ }).click();
  await expect(rows(page)).toHaveCount(3);
  const file = await download(page, page.locator('#exportMainBtn'));
  expect(file.name).toMatch(/^room_credits_active_\d{4}-\d{2}-\d{2}\.csv$/);
  expect(file.lines[0]).toBe('Sr No,Card No,Mumukshu Name,Mobile No,Center,Status,ROOM Credit Balance');
  expect(file.lines).toHaveLength(4);
  const line = file.lines.find((l) => l.includes(tricky.cardno));
  expect(line).toContain(`"${tricky.name.replace(/"/g, '""')}"`);
  expect(line.endsWith(',250')).toBe(true);

  await page.getByPlaceholder(/Search by/).fill('nobody at all');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(rows(page)).toHaveText('No members found.');
  await page.locator('#exportMainBtn').click();
  await expect.poll(() => page.dialogs.at(-1)).toBe('No data to export.');
});

test('the ledger shows credit given back, with the booking behind it and a statement to download', async ({ staff, context, world, db, api }) => {
  const { hetal } = world.people;
  const id = world.bookings.hetalStay;
  await history(api, db, world);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('roomAdmin', PAGE);
  await openLedger(page, hetal.name);

  await expect(page.locator('#modalMemberInfo')).toContainText('₹2,100');
  await expect(lines(page)).toHaveCount(1);
  await expect(lines(page)).toContainText('+ Added');
  await expect(lines(page)).toContainText('+ ₹2,100');
  await expect(page.locator('#modalLedgerNote')).toContainText('Total credits added: ₹2,100 | Total credits redeemed: ₹0 | Net remaining balance: ₹2,100');

  await lines(page).getByTitle('Copy Booking ID').click();
  await expect(lines(page).getByTitle('Copy Booking ID')).toHaveText('✓');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
  await expect(lines(page).getByTitle('Copy Booking ID')).toHaveText('📋');

  await lines(page).getByRole('link', { name: id }).click();
  await expect(detail(page)).toContainText(id);
  await expect(detail(page)).toContainText('CANCELLED');
  await expect(detail(page)).toContainText('19A');
  await expect(detail(page)).toContainText('3 night(s)');
  await expect(detail(page)).toContainText('Credits Added: + ₹2,100');
  await detail(page).getByRole('button', { name: 'Close' }).click();
  await expect(detail(page)).toBeHidden();

  const file = await download(page, page.locator('#exportLedgerBtn'));
  expect(file.name).toMatch(new RegExp(`^room_ledger_${hetal.cardno}_\\d{4}-\\d{2}-\\d{2}\\.csv$`));
  expect(file.lines).toContain(`Member Name,"${hetal.name}"`);
  expect(file.lines).toContain('Current Balance,2100');
  expect(file.lines.find((l) => l.includes(id))).toMatch(/,Added,2100,0,2100,2100$/);
  expect(file.lines).toContain('Total Credits Added,2100');

  await lines(page).getByRole('link', { name: id }).click();
  await page.keyboard.press('Escape');
  await expect(detail(page)).toBeHidden();
  await expect(ledger(page)).toBeHidden();

  // A press on the dark area around a window closes it.
  await openLedger(page, hetal.name);
  await lines(page).getByRole('link', { name: id }).click();
  await detail(page).click({ position: { x: 5, y: 5 } });
  await expect(detail(page)).toBeHidden();
  await ledger(page).click({ position: { x: 5, y: 5 } });
  await expect(ledger(page)).toBeHidden();
  await openLedger(page, hetal.name);
  await ledger(page).getByRole('button', { name: '×' }).click();
  await expect(ledger(page)).toBeHidden();
});

test('the ledger shows credit that was spent, or says there is none', async ({ staff, world, db, api }) => {
  const { dev, pooja } = world.people;
  await history(api, db, world);
  const page = await staff('roomAdmin', PAGE);
  await openLedger(page, dev.name);
  await expect(lines(page)).toContainText('- Used');
  await expect(lines(page)).toContainText('- ₹1,400');
  await expect(page.locator('#modalLedgerNote')).toContainText('Total credits redeemed: ₹1,400');
  await lines(page).getByRole('link').click();
  await expect(detail(page)).toContainText('Credits Redeemed: ₹1,400');
  await expect(detail(page)).toContainText('Total Booking Value: ₹1,400');
  await page.keyboard.press('Escape');

  await openLedger(page, pooja.name);
  await expect(lines(page)).toHaveText('No room credit transactions recorded for this card.');
  await page.locator('#exportLedgerBtn').click();
  await expect.poll(() => page.dialogs.at(-1)).toBe('No transactions to export.');
});

for (const [title, fault, payNow] of [
  ['credit spent on a stay still to be paid at the office is in the ledger', 'known: credit used on a booking that is not yet paid for is missing from the ledger', false],
  ['credit spent stays in the ledger after staff record the payment with a remark', 'known: a remark typed with the office payment wipes the credit used from the ledger', true]
]) {
  test(title, async ({ staff, world, db, api }) => {
    test.fail(true, fault);
    const { pooja } = world.people;
    await book(api, pooja.cardno, 1, 9);
    const [{ bookingid }] = await db("SELECT bookingid FROM room_booking WHERE cardno = ? AND status = 'pending'", [pooja.cardno]);
    if (payNow) await api('PUT', '/admin/stay/update_booking_status', { bookingid, status: 'pending checkin', description: 'paid in cash' }, 'roomAdmin');
    const page = await staff('roomAdmin', PAGE);
    await page.getByPlaceholder(/Search by/).fill(pooja.cardno);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(count(page)).toHaveText('Showing 1 matching card(s)');
    await openLedger(page, pooja.name);
    await expect(page.locator('#modalMemberInfo')).toContainText('₹0');
    await expect(lines(page)).toContainText('- ₹5,000', { timeout: 2000 });
  });
}

test('the page says when the list or a ledger cannot be loaded', async ({ staff, stack, world }) => {
  const page = await staff('roomAdmin', PAGE);
  await expect(rows(page)).toHaveCount(1);
  await stack.control('POST /network', { mode: 'down', match: '/stay/credits' });
  await openLedger(page, world.people.pooja.name);
  await expect(lines(page)).toHaveText('Failed to load transaction history: Failed to fetch');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(rows(page)).toHaveText('Failed to load room credits: Failed to fetch');
  await stack.control('POST /network', { mode: 'up' });
  await page.evaluate(() => sessionStorage.setItem('token', 'no.longer.good'));
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(rows(page)).toContainText('Failed to load room credits: Server returned 4');
});

test('kiosk and gate staff cannot read anyone\'s credit', async ({ world, api, watched }) => {
  for (const role of ['kioskAdmin', 'gateAdmin']) {
    for (const path of ['/admin/stay/credits', `/admin/stay/credits/history?cardno=${world.people.pooja.cardno}`]) {
      expect([401, 403]).toContain((await api('GET', path, null, role)).status);
    }
  }
});
