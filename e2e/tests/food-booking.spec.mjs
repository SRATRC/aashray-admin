// Booking and cancelling meals for one person, and for groups of guests.
import { test, expect, saw } from '../test.mjs';

const PERSON = '/admin/food/manageFood.html';
const GROUP = '/admin/food/manageBulkFood.html';
const day = (world, n) => new Date(Date.parse(world.today) + n * 864e5).toISOString().slice(0, 10);
const mealsOf = (db, cardno, date) =>
  db('SELECT breakfast, lunch, dinner, spicy, hightea, bookedBy FROM food_db WHERE cardno = ? AND date = ?', [cardno, date]);
const charges = (db, cardno) =>
  db("SELECT category, amount, discount, status FROM transactions WHERE cardno = ? AND category IN ('breakfast','lunch','dinner') ORDER BY category, createdAt", [cardno]);
const credit = async (db, cardno) => {
  const [{ credits }] = await db('SELECT credits FROM card_db WHERE cardno = ?', [cardno]);
  return (typeof credits === 'string' ? JSON.parse(credits) : credits)?.food ?? 0;
};
const rows = (page) => page.locator('#bookingsTableBody tr');

async function fill(page, { phone, card, from, to = from, meals = [] }) {
  if (phone) {
    await page.getByLabel('Enter Mobile No:').fill(phone);
    await page.getByLabel('Enter Mobile No:').blur();
  }
  if (card) await page.getByLabel('Or Card No:').fill(card);
  if (from) await page.getByLabel('Start Date:').fill(from);
  if (to) await page.getByLabel('End Date:').fill(to);
  for (const meal of meals) await page.getByLabel(meal).check();
}
const submit = (page) => page.getByRole('button', { name: 'Submit' }).click();
const existing = (page) => page.getByRole('link', { name: 'Get Existing Bookings' }).click();
const book = (api, world, person, meals, n = 1) =>
  api('POST', '/admin/food/book', { cardno: person.cardno, start_date: day(world, n), end_date: day(world, n), spicy: 1, hightea: 'NONE', breakfast: 0, lunch: 0, dinner: 0, ...meals }, 'foodAdmin');

test('staff book meals by phone number for a guest, who is charged for each meal', async ({ staff, world, db }) => {
  const { tara } = world.people;
  const page = await staff('foodAdmin', PERSON);
  await fill(page, { phone: tara.phone, from: day(world, 1), to: day(world, 2), meals: ['Breakfast', 'Lunch'] });
  await expect(page.getByLabel('Name:')).toHaveValue(tara.name);
  await expect(page.getByLabel('Or Card No:')).toHaveValue(tara.cardno);
  await page.getByLabel('Spice Level:').selectOption('0');
  await page.getByLabel('Tea/Coffee:').selectOption('TEA');
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(page.dialogs[0]).not.toContain('Error');
  expect(await mealsOf(db, tara.cardno, day(world, 1))).toEqual([expect.objectContaining({ breakfast: 1, lunch: 1, dinner: 0, spicy: 0, hightea: 'TEA' })]);
  expect(await mealsOf(db, tara.cardno, day(world, 2))).toHaveLength(1);
  expect(await charges(db, tara.cardno)).toEqual([
    { category: 'breakfast', amount: 60, discount: 0, status: 'cash pending' }, { category: 'breakfast', amount: 60, discount: 0, status: 'cash pending' },
    { category: 'lunch', amount: 120, discount: 0, status: 'cash pending' }, { category: 'lunch', amount: 120, discount: 0, status: 'cash pending' }
  ]);
});

test('a member books by card number without being charged, and the same meal is not booked twice', async ({ staff, world, db }) => {
  const { asha } = world.people;
  const page = await staff('foodAdmin', PERSON);
  const order = { card: asha.cardno, from: day(world, 1), meals: ['Dinner'] };
  await fill(page, order);
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(1);
  await page.waitForLoadState('load');
  await fill(page, order);
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(2);
  expect(await mealsOf(db, asha.cardno, day(world, 1))).toEqual([expect.objectContaining({ breakfast: 0, lunch: 0, dinner: 1 })]);
  expect(await charges(db, asha.cardno)).toEqual([]);
});

test('incomplete or past-dated bookings are refused', async ({ staff, world, db }) => {
  const { asha } = world.people;
  const page = await staff('foodAdmin', PERSON);
  await submit(page);
  await saw(page, 'Please specify Mobile No. or Card No.');
  await existing(page);
  await expect.poll(() => page.dialogs.length).toBe(2);
  await fill(page, { card: asha.cardno });
  await submit(page);
  await saw(page, 'Please select at least one meal option.');
  await fill(page, { from: day(world, -3), meals: ['Lunch'] });
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(4);
  expect(page.dialogs[3]).toMatch(/^Error: /);
  expect(await mealsOf(db, asha.cardno, day(world, -3))).toEqual([]);
});

test('cancelling one meal with the bin gives back the credit that paid for it', async ({ staff, api, world, db, stack }) => {
  const { tara } = world.people;
  const page = await staff('foodAdmin', null);
  await db(`UPDATE card_db SET credits = '{"food":600}' WHERE cardno = ?`, [tara.cardno]);
  expect((await book(api, world, tara, { lunch: 1, dinner: 1 })).status).toBe(200);
  expect(await credit(db, tara.cardno)).toBe(360);
  await page.goto(`${stack.panel}${PERSON}`);
  await fill(page, { card: tara.cardno });
  await existing(page);
  await rows(page).filter({ hasText: 'lunch' }).locator('a').dispatchEvent('click'); // its icon comes from a font the test does not load
  await expect(page.getByRole('dialog')).toContainText('Meal Cancelled');
  await expect(rows(page)).toHaveCount(1);
  expect(await credit(db, tara.cardno)).toBe(480);
  expect(await charges(db, tara.cardno)).toEqual([
    expect.objectContaining({ category: 'dinner', status: 'completed', discount: 120 }),
    expect.objectContaining({ category: 'lunch', status: 'credited' })
  ]);
});

test('selected meals are cancelled only after staff confirm', async ({ staff, api, world, db }) => {
  const { asha } = world.people;
  await book(api, world, asha, { breakfast: 1, lunch: 1, dinner: 1 });
  const page = await staff('foodAdmin', PERSON);
  await fill(page, { card: asha.cardno });
  await existing(page);
  await expect(rows(page)).toHaveCount(3);
  const remove = page.getByRole('button', { name: 'Delete Selected' });
  await remove.click();
  await expect(page.getByText('Please select at least one meal to delete.')).toBeVisible();
  await page.getByRole('button', { name: 'OK' }).click();

  await rows(page).filter({ hasText: 'breakfast' }).getByRole('checkbox').check();
  await rows(page).filter({ hasText: 'lunch' }).getByRole('checkbox').check();
  await remove.click();
  await expect(page.getByText('This will cancel 2 meal(s).')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await mealsOf(db, asha.cardno, day(world, 1))).toEqual([expect.objectContaining({ breakfast: 1, lunch: 1, dinner: 1 })]);
  await remove.click();
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await expect(page.getByText('2 meal(s) cancelled.')).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  expect(await mealsOf(db, asha.cardno, day(world, 1))).toEqual([expect.objectContaining({ breakfast: 0, lunch: 0, dinner: 1 })]);
});

test('the search box narrows the list, and "select all" leaves hidden meals alone', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: "select all" also picks meals hidden by the search box, so they are cancelled too');
  const { asha } = world.people;
  await book(api, world, asha, { breakfast: 1, lunch: 1, dinner: 1 });
  const page = await staff('foodAdmin', PERSON);
  await fill(page, { card: asha.cardno });
  await existing(page);
  await page.getByPlaceholder('Search...').fill('lunch');
  await expect(rows(page).filter({ visible: true })).toHaveCount(1);
  await page.locator('#selectAllMeals').check();
  await page.getByRole('button', { name: 'Delete Selected' }).click();
  await expect(page.getByText('This will cancel 1 meal(s).')).toBeVisible({ timeout: 2000 });
});

test('after the last meal is cancelled the list is empty', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: after cancelling the last meal it stays on screen with a "No bookings found" error');
  const { asha } = world.people;
  await book(api, world, asha, { lunch: 1 });
  const page = await staff('foodAdmin', PERSON);
  await fill(page, { card: asha.cardno });
  await existing(page);
  await rows(page).locator('a').dispatchEvent('click');
  await expect.poll(() => mealsOf(db, asha.cardno, day(world, 1))).toEqual([expect.objectContaining({ lunch: 0 })]);
  await expect(rows(page)).toHaveCount(0, { timeout: 2000 });
});

test('a mistyped phone number does not keep the last person selected', async ({ staff, world }) => {
  test.fail(true, 'known: an unknown phone number keeps the previous person\'s card, so meals go to the wrong person');
  const page = await staff('foodAdmin', PERSON);
  await fill(page, { phone: world.people.tara.phone });
  await expect(page.getByLabel('Name:')).toHaveValue(world.people.tara.name);
  await fill(page, { phone: '5999999999' });
  await expect(page.getByLabel('Name:')).toHaveValue('');
  await expect(page.getByLabel('Or Card No:')).toHaveValue('', { timeout: 2000 });
});

test('two staff cancelling the same meal at once give the money back once', async ({ api, world, db, watched }) => {
  test.fail(true, 'known: two staff cancelling the same meals at the same moment return the food credit twice');
  const { tara } = world.people;
  await db(`UPDATE card_db SET credits = '{"food":600}' WHERE cardno = ?`, [tara.cardno]);
  await book(api, world, tara, { lunch: 1 });
  const [{ id }] = await db('SELECT id FROM food_db WHERE cardno = ?', [tara.cardno]);
  const cancel = () => api('PUT', '/admin/food/cancel_multiple', { meals: [{ bookingid: id, mealType: 'lunch' }] }, 'foodAdmin');
  await Promise.all([cancel(), cancel(), cancel()]);
  expect(await credit(db, tara.cardno)).toBe(600);
});

test('a server that cannot be reached is reported, and nothing is cancelled', async ({ staff, api, world, db, stack }) => {
  const { asha } = world.people;
  await book(api, world, asha, { lunch: 1, dinner: 1 });
  const page = await staff('foodAdmin', PERSON);
  await fill(page, { card: asha.cardno });
  await existing(page);
  await expect(rows(page)).toHaveCount(2);
  await stack.control('POST /network', { mode: 'down', match: '/food/' });
  await rows(page).first().locator('a').dispatchEvent('click');
  await expect(page.getByRole('dialog')).toContainText('Unexpected Error');
  await page.getByRole('button', { name: 'OK' }).click();
  await page.locator('#selectAllMeals').check();
  await page.getByRole('button', { name: 'Delete Selected' }).click();
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await expect(page.getByRole('dialog')).toContainText('Error');
  await page.getByRole('button', { name: 'OK' }).click();
  await existing(page);
  await expect.poll(() => page.dialogs.length).toBe(1);
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(2);
  await stack.control('POST /network', { mode: 'down', match: '/card/by-mobile' });
  await page.getByLabel('Enter Mobile No:').fill(asha.phone);
  await page.getByLabel('Enter Mobile No:').blur();
  await saw(page, 'Failed to look up mobile number');
  expect(await mealsOf(db, asha.cardno, day(world, 1))).toEqual([expect.objectContaining({ lunch: 1, dinner: 1 })]);
});

// ---- groups ----

const groupsOf = (db, cardno, date) =>
  db('SELECT guestCount, breakfast, lunch, dinner, breakfast_plate_issued, lunch_plate_issued, department FROM bulk_food_booking WHERE cardno = ? AND date = ?', [cardno, date]);

async function group(page, { card, phone, date, count, department, meals = [] }) {
  if (card) await page.getByLabel('Card No:').fill(card);
  if (phone) await page.getByLabel('Mobile No.:').fill(phone);
  if (date) await page.getByLabel('Date:').fill(date);
  if (count) await page.getByLabel('Guest Count:').fill(count);
  if (department) await page.getByLabel('Department:').selectOption(department);
  for (const meal of meals) await page.getByLabel(meal).check();
}
const groupList = (page) => page.getByRole('link', { name: 'Get Existing Guest Bookings' }).click();
// columns: date, name, phone, department, guests, breakfast, lunch, dinner, then plates issued for each
const cell = (line, n) => line.locator('td').nth(n);
const plus = (line, n) => line.locator('td').nth(n).getByRole('button', { name: '➕' });
const minus = (line, n) => line.locator('td').nth(n).getByRole('button', { name: '➖' });

test('staff book a group of guests, and the host is told', async ({ staff, world, db, sent }) => {
  const { asha } = world.people;
  const page = await staff('foodAdmin', GROUP);
  await group(page, { phone: asha.phone, date: day(world, 2), count: '25', department: 'SREC', meals: ['Breakfast', 'Lunch'] });
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(page.dialogs[0]).not.toContain('Error');
  expect(await groupsOf(db, asha.cardno, day(world, 2)))
    .toEqual([{ guestCount: 25, breakfast: 25, lunch: 25, dinner: 0, breakfast_plate_issued: 0, lunch_plate_issued: 0, department: 'SREC' }]);
  const [told] = (await sent()).whatsapp.filter((m) => m.template === 'bulk_food_booking_confirmed');
  expect(told.to).toContain(asha.phone);
  expect(JSON.stringify(told)).toContain('25');
});

test('a group booking without a person, a meal or a known card is refused', async ({ staff, db }) => {
  const page = await staff('foodAdmin', GROUP);
  await group(page, { count: '5' });
  await submit(page);
  await saw(page, 'Please specify either Card No. or Mobile No.');
  await groupList(page);
  await expect.poll(() => page.dialogs.length).toBe(2);
  await page.waitForLoadState('load');
  await group(page, { card: '9999999999', count: '5' });
  await submit(page);
  await saw(page, 'Please select at least one meal option.');
  await page.waitForLoadState('load');
  await group(page, { card: '9999999999', count: '5', meals: ['Lunch'] });
  await submit(page);
  await saw(page, 'No card found');
  await page.waitForLoadState('load');
  await group(page, { card: '9999999999' });
  await groupList(page);
  await saw(page, /No bookings found/);
  expect(await db('SELECT COUNT(*) AS n FROM bulk_food_booking')).toEqual([{ n: 2 }]);
});

test('a group cannot have fewer than no guests', async ({ staff, world, db }) => {
  test.fail(true, 'known: a group booking accepts a negative number of guests');
  const { asha } = world.people;
  const page = await staff('foodAdmin', GROUP);
  await group(page, { card: asha.cardno, date: day(world, 2), count: '-5', meals: ['Lunch'] });
  await submit(page);
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(await groupsOf(db, asha.cardno, day(world, 2))).toEqual([]);
});

test('staff change the number of meals and record the plates served to a group', async ({ staff, world, db }) => {
  const { rohan } = world.people;
  const page = await staff('foodAdmin', GROUP);
  await group(page, { card: rohan.cardno });
  await groupList(page);
  const today = page.locator('#bookingsTableBody tr').filter({ hasText: 'RC' });
  await expect(cell(today, 4)).toHaveText('10');

  await minus(today, 8).click();
  await saw(page, 'Cannot go below 0');
  await plus(today, 8).click();
  await saw(page, 'Cannot issue more than booked');
  await plus(today, 9).click();
  await expect(cell(today, 9)).toContainText('1');
  await plus(today, 9).click();
  await expect(cell(today, 9)).toContainText('2');
  await minus(today, 9).click();
  await expect(cell(today, 9)).toContainText('1');
  await minus(today, 5).click();
  await saw(page, 'Cannot be negative');

  await plus(today, 6).click();
  await plus(today, 6).click();
  await minus(today, 7).click();
  await plus(today, 5).click();
  await expect(cell(today, 4)).toHaveText('12');
  await expect.poll(() => groupsOf(db, rohan.cardno, world.today), { timeout: 10_000 })
    .toEqual([{ guestCount: 12, breakfast: 1, lunch: 12, dinner: 9, breakfast_plate_issued: 0, lunch_plate_issued: 1, department: 'RC' }]);

  const tomorrow = page.locator('#bookingsTableBody tr').filter({ hasText: 'Smilestones' });
  await plus(tomorrow, 9).click();
  await saw(page, "Plates can only be issued for today's bookings.");
});

test('a change to a group that cannot be saved is reported and the list reloads', async ({ staff, world, db, stack }) => {
  const { rohan } = world.people;
  const page = await staff('foodAdmin', GROUP);
  await group(page, { card: rohan.cardno });
  await groupList(page);
  const today = page.locator('#bookingsTableBody tr').filter({ hasText: 'RC' });
  await expect(cell(today, 4)).toHaveText('10');
  await stack.control('POST /network', { mode: 'down', match: 'update_plate_issued' });
  await plus(today, 9).click();
  await saw(page, 'Network error');
  await stack.control('POST /network', { mode: 'down', match: 'edit_bulk_booking' });
  await plus(today, 6).click();
  await saw(page, 'Network error saving updates');
  await expect(cell(today, 6)).toContainText('10');
  await stack.control('POST /network', { mode: 'down', match: 'bulk_booking' });
  await groupList(page);
  await saw(page, /^Error:/);
  await page.waitForLoadState('load');
  await group(page, { card: rohan.cardno, count: '3', meals: ['Lunch'] });
  await submit(page);
  await expect.poll(() => page.dialogs.filter((m) => m.startsWith('Error:')).length).toBeGreaterThan(1);
  expect((await groupsOf(db, rohan.cardno, world.today))[0]).toMatchObject({ lunch: 10, lunch_plate_issued: 0 });
});

test('Smilestones staff book only for their department, and not at the last minute', async ({ staff, world, db }) => {
  const { asha } = world.people;
  const page = await staff('smilesAdmin', GROUP);
  await expect(page.getByLabel('Department:')).toBeDisabled();
  await expect(page.getByLabel('Department:').locator('option')).toHaveText([/Smilestones/]);
  await expect(page.getByLabel('Department:')).toHaveValue('Smilestones');
  await expect(page.getByRole('columnheader', { name: 'Lunch Issued' })).toBeHidden();
  await group(page, { card: asha.cardno, date: world.today, count: '4', meals: ['Dinner'] });
  await submit(page);
  await saw(page, 'Meals must be booked by 11:00 AM the day before.');
  expect(await groupsOf(db, asha.cardno, world.today)).toEqual([]);
  await page.waitForLoadState('load');
  await expect(page.getByLabel('Department:')).toBeDisabled();
  await group(page, { card: asha.cardno, date: day(world, 3), count: '4', meals: ['Dinner'] });
  await submit(page);
  await expect.poll(() => groupsOf(db, asha.cardno, day(world, 3))).toEqual([expect.objectContaining({ dinner: 4, department: 'Smilestones' })]);
  await page.waitForLoadState('load');
  await group(page, { card: asha.cardno });
  await groupList(page);
  await expect(page.locator('#bookingsTableBody tr td')).toHaveCount(8);
});

test('after 8 pm Smilestones staff cannot change tomorrow', async ({ staff, world, db, stack }) => {
  const { rohan } = world.people;
  await stack.control('POST /clock', { at: '21:00' });
  const page = await staff('smilesAdmin', null);
  await page.goto(`${stack.panel}${GROUP}`);
  await group(page, { card: rohan.cardno });
  await groupList(page);
  const tomorrow = page.locator('#bookingsTableBody tr').filter({ hasText: 'Smilestones' });
  await plus(tomorrow, 6).click();
  await saw(page, "You can't edit tomorrow's booking after 8:00 PM today.");
  expect((await groupsOf(db, rohan.cardno, day(world, 1)))[0].lunch).toBe(25);
});
