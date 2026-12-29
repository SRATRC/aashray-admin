// Food credit: who holds some, what each person earned and spent, and the files staff take away.
import fs from 'node:fs';
import { test, expect, saw } from '../test.mjs';

const PAGE = '/admin/food/foodCredits.html';
const table = (page) => page.locator('#foodCreditsTable tbody tr');
const ledger = (page) => page.locator('#modalLedgerTable tbody tr');

async function csv(page, name) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
  return { name: file.suggestedFilename(), lines: fs.readFileSync(await file.path(), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.replaceAll('"', '')) };
}

// Pooja earned 120 back and later spent 100 of their credit; Dev has spent all theirs.
async function history(db, world) {
  const { pooja, dev } = world.people;
  const add = (id, cardno, bookingid, amount, discount, description, status, order) =>
    db(`INSERT INTO transactions (id, cardno, bookingid, category, amount, discount, description, razorpay_order_id, status, updatedBy, createdAt, updatedAt)
        VALUES (?, ?, ?, 'lunch', ?, ?, ?, ?, ?, 'e2e', ?, ?)`, [id, cardno, bookingid, amount, discount, description, order, status, `2020-03-0${id % 10} 06:00:00`, `2020-03-0${id % 10} 06:00:00`]);
  await add(900001, pooja.cardno, 'meal-returned', 120, 0, 'credits added: 120', 'credited', null);
  await add(900002, pooja.cardno, 'meal-part-credit', 20, 100, 'credits used: 100', 'completed', 'order_part');
  await add(900003, dev.cardno, 'meal-spent', 0, 120, 'credits used: 120', 'completed', null);
}

async function open(staff, stack, db, world) {
  const page = await staff('foodAdmin', null);
  await history(db, world);
  await page.goto(stack.panel + PAGE);
  await expect(table(page)).toHaveCount(2);
  return page;
}
const line = (page, who) => table(page).filter({ hasText: who.cardno });
const view = (page, who) => line(page, who).getByRole('button', { name: 'View Ledger' }).click();

test('the list shows who holds food credit and how much in all, and exports what is shown', async ({ staff, stack, db, world }) => {
  const { pooja, dev } = world.people;
  const page = await open(staff, stack, db, world);
  await expect(page.locator('#metricActiveMembers')).toHaveText('1');
  await expect(page.locator('#metricTotalCredits')).toHaveText('₹600');
  await expect(page.locator('#resultCountLabel')).toHaveText('Showing 2 members (1 with active balance)');
  await expect(line(page, pooja)).toContainText('₹600');
  await expect(line(page, dev)).toContainText('₹0');

  await page.getByRole('button', { name: 'Active (> ₹0)' }).click();
  await expect(table(page)).toHaveCount(1);
  const file = await csv(page, /Export CSV/);
  expect(file.name).toMatch(/^food_credits_active_\d{4}-\d{2}-\d{2}\.csv$/);
  expect(file.lines.filter(Boolean)).toEqual([
    'Sr No,Card No,Mumukshu Name,Mobile No,Center,Status,FOOD Credit Balance',
    `1,${pooja.cardno},${pooja.name},${pooja.phone},Mumbai,MUMUKSHU,600`
  ]);
  await page.getByRole('button', { name: '₹0 History' }).click();
  await expect(table(page)).toHaveCount(1);
  await expect(line(page, dev)).toBeVisible();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(table(page)).toHaveCount(2);
});

test('staff search any card by name or number, and clear the search', async ({ staff, stack, db, world }) => {
  const { asha } = world.people;
  const page = await open(staff, stack, db, world);
  const search = page.getByPlaceholder('Search by Card No, Mobile, or Member Name...');
  await search.fill(asha.phone);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(table(page)).toHaveCount(1);
  await expect(page.locator('#resultCountLabel')).toHaveText('Showing 1 matching card(s)');
  await expect(page.locator('#summaryCardsContainer')).toBeHidden();
  await view(page, asha);
  await expect(ledger(page)).toHaveText('No food credit transactions recorded for this card.');
  await page.getByRole('button', { name: /Export Statement/ }).click();
  await saw(page, 'No transactions to export.');
  await page.keyboard.press('Escape');

  await search.fill('nobody at all');
  await search.press('Enter');
  await expect(table(page)).toHaveText('No members found.');
  await page.getByRole('button', { name: /Export CSV/ }).click();
  await saw(page, 'No data to export.');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(search).toHaveValue('');
  await expect(table(page)).toHaveCount(2);
});

test('the ledger adds up what was given and used, opens a booking, copies ids and exports', async ({ staff, stack, db, world, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { pooja } = world.people;
  const page = await open(staff, stack, db, world);
  await view(page, pooja);
  await expect(page.locator('#modalMemberInfo')).toContainText(pooja.name);
  await expect(ledger(page)).toHaveCount(2);
  await expect(ledger(page).nth(0)).toContainText('+ Added');
  await expect(ledger(page).nth(1)).toContainText('- ₹100(Paid ₹20 • Total ₹120)');
  await expect(page.locator('#modalLedgerNote')).toContainText('Total credits added: ₹120 | Total credits redeemed: ₹100 | Net remaining balance: ₹600');

  await ledger(page).nth(1).getByTitle('Copy Booking ID').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('meal-part-credit');
  await expect(ledger(page).nth(1).getByTitle('Copy Booking ID')).toHaveText('✓');

  const details = page.locator('#bookingDetailBody');
  await ledger(page).nth(1).getByRole('link', { name: 'meal-part-credit' }).click();
  await expect(details).toContainText(/Credits Redeemed:\s*₹100/);
  await expect(details).toContainText(/Paid Online:\s*₹20/);
  await expect(details).toContainText(/Total Booking Value:\s*₹120/);
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(details).toBeHidden();
  await ledger(page).nth(0).getByRole('link', { name: 'meal-returned' }).click();
  await expect(details).toContainText(/Credits Added:\s*\+ ₹120/);
  await page.locator('#bookingDetailModal').click({ position: { x: 5, y: 5 } });
  await expect(details).toBeHidden();

  const file = await csv(page, /Export Statement/);
  expect(file.name).toContain(`food_ledger_${pooja.cardno}_`);
  expect(file.lines).toContain('Current Balance,600');
  expect(file.lines.find((l) => l.includes('meal-part-credit'))).toContain('order_part');
  await page.locator('#ledgerModal').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#ledgerModal')).toBeHidden();
});

test('credit used on a meal that is still to be paid is in the ledger', async ({ staff, stack, db, world, api }) => {
  test.fail(true, 'known: food credit spent on a meal that still has money to pay is missing from the ledger');
  const { tara } = world.people;
  const page = await staff('foodAdmin', null);
  await db(`UPDATE card_db SET credits = '{"food":100}' WHERE cardno = ?`, [tara.cardno]);
  const date = new Date(Date.parse(world.today) + 864e5).toISOString().slice(0, 10);
  await api('POST', '/admin/food/book', { cardno: tara.cardno, start_date: date, end_date: date, lunch: 1, spicy: 1, hightea: 'NONE' }, 'foodAdmin');
  await page.goto(stack.panel + PAGE);
  await page.getByPlaceholder('Search by Card No, Mobile, or Member Name...').fill(tara.cardno);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await view(page, tara);
  await expect(page.locator('#modalMemberInfo')).toContainText(tara.name);
  await expect(page.locator('#modalLedgerTable')).toContainText('₹100', { timeout: 2000 });
});

test('a list or ledger that cannot load says so', async ({ staff, stack, db, world }) => {
  const { pooja } = world.people;
  const page = await open(staff, stack, db, world);
  await stack.control('POST /network', { mode: 'down', match: 'credits/history' });
  await view(page, pooja);
  await expect(ledger(page)).toContainText('Failed to load transaction history');
  await page.locator('#ledgerModal .ledger-modal-close').click();
  await stack.control('POST /network', { mode: 'down', match: '/food/credits' });
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(table(page)).toContainText('Failed to load food credits');
});

test('only food staff can read food credit', async ({ api, world, watched }) => {
  for (const role of ['gateAdmin', 'officeAdmin', 'foodPlateAdmin']) {
    expect((await api('GET', '/admin/food/credits', null, role)).status, role).toBe(401);
    expect((await api('GET', `/admin/food/credits/history?cardno=${world.people.pooja.cardno}`, null, role)).status, role).toBe(401);
  }
});
