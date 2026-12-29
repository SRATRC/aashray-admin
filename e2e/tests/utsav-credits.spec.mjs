// Utsav Credit Management: who holds credit, and the ledger that explains each balance.
import fs from 'node:fs';
import { test, expect, saw } from '../test.mjs';
import { day, row } from './utsav.helpers.mjs';

const PAGE = '/admin/utsav/utsavCredits.html';
const lines = (page) => page.locator('#utsavCreditsTable tbody tr:visible');
const ledger = (page) => page.locator('#modalLedgerTable tbody tr');
const csv = async (page, button) => {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: file.suggestedFilename(), text: fs.readFileSync(await file.path(), 'utf8') };
};

/** Pooja spends her credit on an Utsav, pays the rest at the office, and staff later cancel with credit. */
async function spend(api, db, world, { upTo = 'admin cancelled' } = {}) {
  const { pooja } = world.people;
  await db(
    "INSERT INTO transactions (cardno, bookingid, category, amount, discount, description, status, updatedBy, createdAt, updatedAt) VALUES (?, 'earlier-booking', 'utsav', 1500, 0, 'credits added: 1500', 'credited', 'admin', NOW() - INTERVAL 30 DAY, NOW() - INTERVAL 30 DAY)",
    [pooja.cardno]
  );
  await api('POST', '/admin/utsav/booking', { utsavid: 1, mumukshus: [{ cardno: pooja.cardno, packageid: 1, arrival: 'self', volunteer: 'none' }] }, 'utsavAdmin');
  const [{ bookingid }] = await db('SELECT bookingid FROM utsav_booking WHERE cardno = ? AND utsavid = 1', [pooja.cardno]);
  for (const status of ['pending', 'confirmed', 'admin cancelled']) {
    const current = (await db('SELECT status FROM utsav_booking WHERE bookingid = ?', [bookingid]))[0].status;
    // The ledger shows the spend and the return separately when they happened at different times.
    await db("UPDATE transactions SET createdAt = NOW() - INTERVAL 1 DAY WHERE bookingid = ?", [bookingid]);
    if (current !== status) {
      const r = await api('PUT', '/admin/utsav/status', { utsav_id: 1, bookingid, status, issueCredits: true }, 'utsavAdmin');
      expect(r.status).toBe(200);
    }
    if (status === upTo) break;
  }
  return bookingid;
}

test('staff see who holds Utsav credit, filter, search and download the list', async ({ staff, world, db }) => {
  const { pooja, tricky, asha } = world.people;
  await db("UPDATE card_db SET credits = JSON_OBJECT('utsav', 250) WHERE cardno = ?", [tricky.cardno]);
  const page = await staff('utsavAdmin', '/admin/utsav/index.html');
  await page.getByRole('link', { name: 'Utsav Credit Management' }).click();

  await expect(page.locator('#metricActiveMembers')).toHaveText('2');
  await expect(page.locator('#metricTotalCredits')).toHaveText('₹1,750');
  await expect(lines(page)).toHaveCount(2);
  await expect(row(page, pooja.cardno)).toContainText('₹1,500');
  await expect(row(page, tricky.cardno)).toContainText(tricky.name);
  await expect(page.locator('#resultCountLabel')).toHaveText('Showing 2 members (2 with active balance)');

  const file = await csv(page, page.locator('#exportMainBtn'));
  expect(file.name).toBe(`utsav_credits_active_${day(0)}.csv`);
  expect(file.text).toContain('Sr No,Card No,Mumukshu Name,Mobile No,Center,Status,UTSAV Credit Balance');
  expect(file.text).toMatch(new RegExp(`"${pooja.cardno}","${pooja.name}",.*,1500`));

  await page.getByPlaceholder(/Search by Card No/).fill(asha.name);
  await page.getByPlaceholder(/Search by Card No/).press('Enter');
  await expect(lines(page)).toHaveCount(1);
  await expect(page.locator('#resultCountLabel')).toHaveText('Showing 1 matching card(s)');
  await expect(page.locator('#summaryCardsContainer')).toBeHidden();
  const filter = (name) => page.locator(`#balanceFilterGroup [data-filter="${name}"]`).click();
  await filter('zero');
  await expect(lines(page)).toHaveCount(1);
  await filter('active');
  await expect(page.locator('#utsavCreditsTable')).toContainText('No members found');
  await page.locator('#exportMainBtn').click();
  await expect.poll(() => page.dialogs).toContain('No data to export.');

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(lines(page)).toHaveCount(2);
  await filter('all');
  await page.getByPlaceholder(/Search by Card No/).fill('%');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('#utsavCreditsTable')).toContainText('No members found');
});

test('the ledger explains a balance after credit was spent and given back', async ({ staff, api, world, db, context }) => {
  const { pooja } = world.people;
  const bookingid = await spend(api, db, world);
  expect((await db('SELECT credits FROM card_db WHERE cardno = ?', [pooja.cardno]))[0].credits.utsav).toBe(4000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('utsavAdmin', PAGE);
  await row(page, pooja.name).getByRole('button', { name: 'View Ledger' }).click();

  await expect(page.locator('#modalMemberInfo')).toContainText('₹4,000');
  await expect(ledger(page)).toHaveCount(3);
  await expect(ledger(page).nth(0)).toContainText('+ ₹1,500');
  await expect(ledger(page).nth(1)).toContainText('- ₹1,500');
  await expect(ledger(page).nth(1)).toContainText('(Paid ₹2,500 • Total ₹4,000)');
  await expect(ledger(page).nth(2)).toContainText('+ ₹4,000');
  await expect(page.locator('#modalLedgerNote')).toContainText(/added: ₹5,500.*redeemed: ₹1,500.*balance: ₹4,000/);

  await ledger(page).nth(1).getByTitle('Copy Booking ID').click();
  await expect(ledger(page).nth(1).getByTitle('Copy Booking ID')).toHaveText('✓');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(bookingid);

  await ledger(page).nth(1).getByRole('link', { name: bookingid }).click();
  const detail = page.locator('#bookingDetailModal');
  await expect(detail).toContainText('CANCELLED');
  await expect(detail).toContainText('Utsav ID');
  await expect(detail).toContainText('₹4,000');
  await detail.getByRole('button', { name: 'Close' }).click();
  await expect(detail).toBeHidden();
  await ledger(page).nth(2).getByRole('link', { name: bookingid }).click();
  await expect(detail).toContainText('Credits Added');
  await detail.click({ position: { x: 5, y: 5 } });
  await expect(detail).toBeHidden();
  await ledger(page).nth(0).getByRole('link', { name: 'earlier-booking' }).click();
  await expect(detail).toContainText('not directly linked');
  await page.keyboard.press('Escape');
  await page.locator('#ledgerModal').waitFor({ state: 'hidden' });
  await row(page, pooja.name).getByRole('button', { name: 'View Ledger' }).click();
  await expect(ledger(page)).toHaveCount(3);

  const file = await csv(page, page.locator('#exportLedgerBtn'));
  expect(file.name).toBe(`utsav_ledger_${pooja.cardno}_${day(0)}.csv`);
  expect(file.text).toContain(`"${bookingid}","-",Used,-1500,2500,4000,0`);
  expect(file.text).toContain('Net Remaining Balance,4000');

  await page.keyboard.press('Escape');
  await expect(page.locator('#ledgerModal')).toBeHidden();
  await row(page, pooja.name).getByRole('button', { name: 'View Ledger' }).click();
  await page.locator('#ledgerModal').getByRole('button', { name: '×' }).click();
  await expect(page.locator('#ledgerModal')).toBeHidden();
  await row(page, pooja.name).getByRole('button', { name: 'View Ledger' }).click();
  await page.locator('#ledgerModal').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#ledgerModal')).toBeHidden();
});

test('a card with no history says so, and server trouble is shown', async ({ staff, stack, world, allow }) => {
  allow({ page: /credit|ledger|401|Failed to load/i });
  const page = await staff('utsavAdmin', PAGE);
  await row(page, world.people.pooja.name).getByRole('button', { name: 'View Ledger' }).click();
  await expect(page.locator('#modalLedgerTable')).toContainText('No utsav credit transactions recorded');
  await page.locator('#exportLedgerBtn').click();
  await expect.poll(() => page.dialogs).toContain('No transactions to export.');
  await page.keyboard.press('Escape');

  await stack.control('POST /network', { mode: 'down', match: '/credits' });
  await row(page, world.people.pooja.name).getByRole('button', { name: 'View Ledger' }).click();
  await expect(page.locator('#modalLedgerTable')).toContainText('Failed to load transaction history');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('#utsavCreditsTable')).toContainText('Failed to load utsav credits');
});

test('other departments cannot read Utsav credit', async ({ api, world, page }) => {
  expect((await api('GET', '/admin/utsav/credits', null, 'officeAdmin')).status).toBe(401);
  expect((await api('GET', `/admin/utsav/credits/history?cardno=${world.people.pooja.cardno}`, null, 'foodAdmin')).status).toBe(401);
});

test('credit spent on a booking still to be paid shows in the ledger', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: the ledger leaves out credit spent on a booking until that booking is paid, so the balance looks unexplained.');
  await spend(api, db, world, { upTo: 'pending' });
  const page = await staff('utsavAdmin', PAGE);
  await row(page, world.people.pooja.name).getByRole('button', { name: 'View Ledger' }).click();
  await expect(ledger(page)).toHaveCount(2, { timeout: 2000 });
});
