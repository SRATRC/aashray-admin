// The serving counter (card tap, QR scan, offline queue), the daily plate count and one person's meal count.
import { test, expect, saw } from '../test.mjs';

const TAP = '/admin/food/issuePlate.html';
const day = (world, n) => new Date(Date.parse(world.today) + n * 864e5).toISOString().slice(0, 10);
const issued = async (db, cardno, date) =>
  (await db('SELECT breakfast_plate_issued AS b, lunch_plate_issued AS l, dinner_plate_issued AS d FROM food_db WHERE cardno = ? AND date = ?', [cardno, date]))[0];

/** Opens a counter page with the computer's clock at this time in India. */
async function counter(staff, stack, world, time, path = TAP) {
  const page = await staff('foodAdmin', null);
  // Only the date is moved, so the camera and the page's own waits keep running.
  await page.addInitScript((target) => {
    const Real = Date;
    window.__now = target;
    window.Date = class extends Real {
      constructor(...a) { super(...(a.length ? a : [window.__now])); }
      static now() { return window.__now; }
    };
  }, Date.parse(`${world.today}T${time}:00+05:30`));
  await page.goto(stack.panel + path);
  return page;
}

async function tap(page, cardno) {
  await page.getByLabel('Tap your card:').fill(cardno);
  await page.getByRole('button', { name: 'Submit' }).click();
}
const message = (page) => page.locator('#alert');

test('a tapped card gets one plate for the meal of that hour', async ({ staff, stack, world, db }) => {
  const { vikram, asha, hetal } = world.people;
  const page = await counter(staff, stack, world, '12:00');
  await tap(page, vikram.cardno);
  await expect(message(page)).toHaveText(`Plate issued for ${vikram.name}`);
  expect(await issued(db, vikram.cardno, world.today)).toEqual({ b: 0, l: 1, d: 0 });
  await tap(page, vikram.cardno);
  await expect(message(page)).toHaveText('Plate for lunch already issued');
  await tap(page, asha.cardno);
  await expect(message(page)).toContainText(/not found/i);
  await expect(page.getByLabel('Tap your card:')).toHaveValue('');

  const clock = (time) => page.evaluate((t) => (window.__now = t), Date.parse(`${world.today}T${time}:00+05:30`));
  await clock('08:00');
  await tap(page, hetal.cardno);
  await expect(message(page)).toHaveText('breakfast not booked');
  await clock('20:00');
  await tap(page, hetal.cardno);
  await expect(message(page)).toContainText(/meal time/i);
  expect(await issued(db, hetal.cardno, world.today)).toEqual({ b: 0, l: 0, d: 0 });
});

test('without internet, taps wait in line and are sent once it returns', async ({ staff, stack, world, db, context }) => {
  const { vikram, asha } = world.people;
  const page = await counter(staff, stack, world, '12:00');
  await context.setOffline(true);
  await expect(page.getByText('Offline Mode')).toBeVisible();
  await tap(page, vikram.cardno);
  await expect(message(page)).toContainText('Saved Offline');
  await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
  await tap(page, vikram.cardno);
  await expect(message(page)).toContainText('already scanned offline recently');
  await tap(page, asha.cardno);
  await expect(page.locator('#queue-count')).toHaveText('2 Pending Scans');
  expect(await issued(db, vikram.cardno, world.today)).toMatchObject({ l: 0 });
  await context.setOffline(false);
  await expect(message(page)).toHaveText('Sync Complete: Issued 1 offline food plates. (1 failed)');
  await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
  expect(await issued(db, vikram.cardno, world.today)).toMatchObject({ l: 1 });
});

test('a server that cannot be reached also queues the tap, and "Sync Now" sends it', async ({ staff, stack, world, db }) => {
  const { vikram } = world.people;
  const page = await counter(staff, stack, world, '12:00');
  await stack.control('POST /network', { mode: 'down', match: '/food/issue' });
  await tap(page, vikram.cardno);
  await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
  await expect(page.getByLabel('Tap your card:')).toBeVisible();
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
  await stack.control('POST /network', { mode: 'up' });
  await page.getByRole('button', { name: 'Sync Now' }).click();
  await expect(message(page)).toContainText('Sync Complete: Issued 1');
  expect(await issued(db, vikram.cardno, world.today)).toMatchObject({ l: 1 });
});

test('an expired or broken sign-in issues no plate and says why', async ({ staff, stack, world, db }) => {
  const { vikram } = world.people;
  const page = await counter(staff, stack, world, '12:00');
  await page.evaluate(() => sessionStorage.setItem('token', 'a.b.c'));
  await tap(page, vikram.cardno);
  await expect(message(page)).toContainText(/token|Unauthorized/i);
  await expect(page.getByLabel('Tap your card:')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('token', 'broken'));
  await tap(page, vikram.cardno);
  await expect(message(page)).toContainText('Not authenticated');
  expect(await issued(db, vikram.cardno, world.today)).toMatchObject({ l: 0 });
});

test.describe('camera scanner', () => {
  const status = (page) => page.locator('#qr-status');
  const SCAN = '/admin/food/issuePlateScan.html';
  // The computer's built-in barcode reader sees nothing here; the page's own reader does.
  test.beforeEach(({ context }) => context.addInitScript(() => delete window.BarcodeDetector));

  test('holding a card\'s code in front of the camera issues the plate', async ({ staff, stack, world, db, camera }) => {
    const { vikram, asha } = world.people;
    const page = await counter(staff, stack, world, '12:00', SCAN);
    await expect(status(page)).toHaveText('Ready to scan...');
    await camera(page, `cardNumber=${vikram.cardno}`);
    await expect(status(page)).toHaveText(`✅ Plate issued to ${vikram.name}`);
    await expect(status(page)).toHaveText('❌ Plate for lunch already issued');
    await camera(page, asha.cardno);
    await expect(status(page)).toContainText(/not found/i);
    await camera(page, 'cardnumber=');
    await expect(message(page)).toHaveText('Invalid QR Code scanned');
    expect(await issued(db, vikram.cardno, world.today)).toEqual({ b: 0, l: 1, d: 0 });
  });

  test('scans made without internet are saved once and sent later', async ({ staff, stack, world, db, camera, context }) => {
    const { vikram } = world.people;
    const page = await counter(staff, stack, world, '12:00', SCAN);
    await expect(status(page)).toHaveText('Ready to scan...');
    await context.setOffline(true);
    await camera(page, vikram.cardno);
    await expect(status(page)).toHaveText(`📦 Saved Offline (${vikram.cardno})`);
    await expect(status(page)).toHaveText(`⚠️ Already Queued (${vikram.cardno})`);
    await camera(page, null);
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
    await context.setOffline(false);
    await expect.poll(() => issued(db, vikram.cardno, world.today)).toMatchObject({ l: 1 });
    await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
  });

  test('a lost server or a bad sign-in is handled while scanning', async ({ staff, stack, world, db, camera }) => {
    const { vikram } = world.people;
    const page = await counter(staff, stack, world, '12:00', SCAN);
    await expect(status(page)).toHaveText('Ready to scan...');
    await stack.control('POST /network', { mode: 'down', match: '/food/issue' });
    await camera(page, vikram.cardno);
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
    await camera(page, null);
    await stack.control('POST /network', { mode: 'up' });
    await page.getByRole('button', { name: 'Sync Now' }).click();
    await expect.poll(() => issued(db, vikram.cardno, world.today)).toMatchObject({ l: 1 });
    await page.evaluate(() => sessionStorage.setItem('token', 'broken'));
    await camera(page, vikram.cardno);
    await expect(message(page)).toContainText('Not authenticated');
  });
});

// ---- plates counted by hand ----

const counts = (db, date) => db('SELECT type, count FROM food_physical_plate WHERE date = ? ORDER BY FIELD(type, "breakfast", "lunch", "dinner")', [date]);
async function plates(page, numbers) {
  for (const [meal, n] of Object.entries(numbers)) await page.getByLabel(`${meal}:`).fill(String(n));
}

test('staff record the day\'s plate counts and later correct them', async ({ staff, world, db }) => {
  const page = await staff('foodPlateAdmin', '/admin/food/plateCount.html');
  await expect(page.getByRole('button', { name: 'Submit' })).toBeEnabled();
  await plates(page, { Breakfast: 110, Lunch: 220, Dinner: 130 });
  await expect(page.locator('#liveTotal')).toHaveText('460');
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, 'All 3 meal plate counts added successfully!');
  await expect(page.getByText('Editing existing counts for this date')).toBeVisible();
  await expect(page.getByLabel('Lunch:')).toHaveValue('220');
  await plates(page, { Lunch: 225 });
  await page.getByRole('button', { name: 'Update' }).click();
  await saw(page, 'Plate counts updated successfully!');
  expect(await counts(db, world.today)).toEqual([{ type: 'breakfast', count: 110 }, { type: 'lunch', count: 225 }, { type: 'dinner', count: 130 }]);
});

test('plate counts that cannot be saved are reported, and a negative count is not sent', async ({ staff, world, db, stack }) => {
  const page = await staff('foodAdmin', '/admin/food/plateCount.html');
  const submit = page.getByRole('button', { name: 'Submit' });
  await expect(submit).toBeEnabled();
  await plates(page, { Breakfast: -1, Lunch: 2, Dinner: 3 });
  await submit.click();
  await expect(page.getByLabel('Breakfast:')).toHaveJSProperty('validity.rangeUnderflow', true);
  await plates(page, { Breakfast: 1 });
  await stack.control('POST /network', { mode: 'down', match: 'physicalPlates' });
  await submit.click();
  await saw(page, /^Error:\nBreakfast/);
  await page.getByLabel('Date:').fill(day(world, -5));
  await expect(page.getByLabel('Lunch:')).toHaveValue('');
  await stack.control('POST /network', { mode: 'up' });
  expect(await counts(db, world.today)).toEqual([]);
});

test('a missing meal count can be added to a day that already has one', async ({ staff, world, db, stack }) => {
  test.fail(true, 'known: if only one meal was counted for a day, the other two can never be saved');
  const page = await staff('foodAdmin', null);
  await page.goto(`${stack.panel}/admin/food/plateCount.html?date=${day(world, -1)}`);
  await expect(page.getByLabel('Lunch:')).toHaveValue('42');
  await plates(page, { Breakfast: 30, Dinner: 35 });
  await page.getByRole('button', { name: 'Update' }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(await counts(db, day(world, -1))).toHaveLength(3);
});

// ---- one person's meals ----

const summary = (page) => page.locator('#mealSummaryTable tr');

test('staff check how many meals a person booked, ate and missed', async ({ staff, api, world, db }) => {
  const { asha } = world.people;
  const page = await staff('foodAdmin', '/admin/food/mealCount.html');
  // Days after the running Utsav, whose meals are not counted.
  await api('POST', '/admin/food/book', { cardno: asha.cardno, start_date: day(world, 5), end_date: day(world, 6), breakfast: 1, lunch: 1, spicy: 1, hightea: 'NONE' }, 'foodAdmin');
  await db('UPDATE food_db SET breakfast_plate_issued = 1 WHERE cardno = ? AND date = ?', [asha.cardno, day(world, 5)]);
  await page.locator('#mobno').fill(asha.phone);
  await page.locator('#start_date').fill(day(world, 5));
  await page.locator('#end_date').fill(day(world, 6));
  await page.getByRole('button', { name: 'Load Report' }).click();
  await expect(page.locator('#personInfo')).toHaveText(`Meal Count for: ${asha.name} (${asha.cardno})`);
  await expect(summary(page).nth(0).locator('td')).toHaveText(['Breakfast', '2', '1', '1']);
  await expect(summary(page).nth(1).locator('td')).toHaveText(['Lunch', '2', '0', '2']);
  await expect(summary(page).nth(2).locator('td')).toHaveText(['Dinner', '0', '0', '0']);
  await page.reload();
  await expect(summary(page).nth(0).locator('td')).toHaveText(['Breakfast', '2', '1', '1']);

  await page.locator('#mobno').fill('5999999999');
  await page.getByRole('button', { name: 'Load Report' }).click();
  await expect(page.locator('#personInfo')).toHaveText('No user found for this mobile');
  await page.locator('#mobno').fill('');
  await page.getByRole('button', { name: 'Load Report' }).click();
  await expect.poll(async () => page.dialogs.length || (await page.locator('#mobno').evaluate((i) => i.validity.valueMissing))).toBeTruthy();
});

test('meals during an Utsav are left out, with a note, and a failed load is reported', async ({ staff, world, stack }) => {
  const { chirag } = world.people;
  const page = await staff('foodAdmin', null);
  await page.goto(`${stack.panel}/admin/food/mealCount.html?mobno=${chirag.phone}&start_date=${world.today}&end_date=${world.today}`);
  await expect(page.locator('#utsavWarning')).toContainText('excluded because of Utsav: Diwali Utsav');
  await expect(summary(page).nth(0).locator('td')).toHaveText(['Breakfast', '0', '0', '0']);
  await stack.control('POST /network', { mode: 'down', match: 'meal-count' });
  await page.getByRole('button', { name: 'Load Report' }).click();
  await expect(page.locator('#alert')).toContainText('Failed to fetch');
});

test('only food staff can issue plates, and counters only count', async ({ api, world, db, watched }) => {
  const { vikram } = world.people;
  for (const role of ['gateAdmin', 'officeAdmin', 'foodPlateAdmin']) {
    expect((await api('POST', `/admin/food/issue/${vikram.cardno}`, { meal: 'lunch' }, role)).status, role).toBe(401);
    expect((await api('POST', '/admin/food/issue/bulk', { cardnos: [vikram.cardno], meal: 'lunch' }, role)).status, role).toBe(401);
  }
  for (const role of ['gateAdmin', 'officeAdmin']) {
    expect((await api('POST', '/admin/food/physicalPlates', { date: world.today, type: 'lunch', count: 1 }, role)).status, role).toBe(401);
  }
  expect(await issued(db, vikram.cardno, world.today)).toMatchObject({ l: 0 });
});
