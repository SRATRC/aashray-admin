// The kitchen menu: look it up, add a day, correct it, remove it, load many days from a spreadsheet.
import XLSX from 'xlsx';
import { test, expect, saw, swap } from '../test.mjs';

const menuOn = (db, date) => db('SELECT breakfast, lunch, dinner FROM menu WHERE date = ?', [date]);
const rows = (page) => page.locator('#menuTable tbody tr');

async function show(page, from, to = from) {
  await page.getByLabel('From Date:').fill(from);
  await page.getByLabel('To Date:').fill(to);
  await page.getByRole('button', { name: 'Filter' }).first().click();
}

async function fill(page, date, meals) {
  if (date) await page.getByLabel('Date:', { exact: true }).fill(date);
  for (const [meal, dish] of Object.entries(meals)) await page.getByLabel(`${meal}:`).fill(dish);
}

test('the food menu leads to every food page', async ({ staff, allow }) => {
  allow({ page: /scanner is not running/ }); // leaving the scanner page without a camera
  const page = await staff('foodAdmin', '/admin/food/index.html');
  const start = page.url();
  const links = {
    'Issue Plate': 'issuePlate', 'Manage Food Bookings': 'manageFood', 'Manage Guest Food Bookings': 'manageBulkFood', 'Plates Issued': 'plateCount',
    'Food Reports': 'foodReport', 'Menu Management': 'fetchMenu', 'Issue Plate - Scanner': 'issuePlateScan', 'Meal Count': 'mealCount',
    'Food Credit Management': 'foodCredits'
  };
  for (const [name, file] of Object.entries(links)) {
    await page.goto(start);
    await page.getByRole('link', { name, exact: true }).click();
    await page.waitForURL(new RegExp(`/food/${file}(\\.html)?`));
    await page.waitForLoadState('networkidle');
  }
});

test('staff add a new day, see it, correct it and remove it', async ({ staff, db }) => {
  const page = await staff('foodAdmin', '/admin/food/fetchMenu.html');
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Add Menu' }).click();
  await fill(page, '2030-01-01', { Breakfast: 'Upma', Lunch: 'Puri, Shaak', Dinner: 'Soup' });
  await page.getByRole('button', { name: 'Add Menu' }).click();
  await saw(page, 'Menu added');
  await page.getByRole('button', { name: 'Add Menu' }).click();
  await saw(page, 'Menu already exists for given date');
  expect(await menuOn(db, '2030-01-01')).toEqual([{ breakfast: 'Upma', lunch: 'Puri, Shaak', dinner: 'Soup' }]);

  await swap(page, 'addMenu', 'fetchMenu');
  await show(page, '2030-01-01', '2030-01-05');
  await expect(rows(page)).toContainText('Puri, Shaak');
  await rows(page).getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Lunch:')).toHaveValue('Puri, Shaak');
  await fill(page, null, { Lunch: 'Dhokla' });
  await page.getByRole('button', { name: 'Update Menu' }).click();
  await saw(page, /updated|Updat/i);
  await page.waitForURL(/fetchMenu/);
  expect(await menuOn(db, '2030-01-01')).toEqual([{ breakfast: 'Upma', lunch: 'Dhokla', dinner: 'Soup' }]);

  await show(page, '2030-01-01');
  await expect(rows(page)).toContainText('Dhokla');
  await rows(page).getByRole('link', { name: 'Delete' }).click();
  await expect.poll(() => menuOn(db, '2030-01-01')).toEqual([]);
});

test('a search with no menu says so, and a failed delete removes nothing', async ({ staff, world, db, stack }) => {
  const page = await staff('foodAdmin', '/admin/food/fetchMenu.html');
  await show(page, '2019-01-01');
  await saw(page, 'No menus found for the given date range.');
  await show(page, world.today);
  await expect(rows(page)).toHaveCount(1);
  await stack.control('POST /network', { mode: 'down', match: '/food/menu' });
  await rows(page).getByRole('link', { name: 'Delete' }).click();
  await expect.poll(() => page.dialogs.filter((m) => m.startsWith('Error:')).length).toBeGreaterThan(1);
  await show(page, world.today);
  await stack.control('POST /network', { mode: 'up' });
  expect(await menuOn(db, world.today)).toHaveLength(1);
});

test('a week of menus loads from a spreadsheet, with either kind of date', async ({ staff, db }) => {
  const sheet = (menus) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(menus), 'Menu');
    return { name: 'week.xlsx', mimeType: 'application/octet-stream', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
  };
  const page = await staff('foodAdmin', '/admin/food/addMenu.html');
  const upload = page.getByRole('button', { name: 'Upload Excel', exact: true });
  await upload.click();
  await saw(page, 'Please select an Excel file.');
  await page.locator('#excelFile').setInputFiles(sheet([
    { date: '2-1-2030', breakfast: 'Idli', lunch: 'Thepla', dinner: 'Kadhi' },
    { date: 47486, breakfast: 'Sheera' } // a real Excel date: 3 January 2030
  ]));
  await upload.click();
  await saw(page, 'Menus uploaded successfully!');
  expect(await menuOn(db, '2030-01-02')).toEqual([{ breakfast: 'Idli', lunch: 'Thepla', dinner: 'Kadhi' }]);
  expect(await menuOn(db, '2030-01-03')).toEqual([{ breakfast: 'Sheera', lunch: '', dinner: '' }]);

  await page.locator('#excelFile').setInputFiles(sheet([{ date: '2-1-2030', breakfast: 'Poha', lunch: 'Thepla', dinner: 'Kadhi' }]));
  await upload.click();
  await expect.poll(() => menuOn(db, '2030-01-02')).toEqual([{ breakfast: 'Poha', lunch: 'Thepla', dinner: 'Kadhi' }]);
  await page.locator('#excelFile').setInputFiles(sheet([{ breakfast: 'No date' }]));
  await upload.click();
  await saw(page, 'Upload failed: No valid menu records found.');
});

test('adding or correcting a menu reports a server that cannot be reached', async ({ staff, world, stack }) => {
  const page = await staff('foodAdmin', '/admin/food/addMenu.html');
  await stack.control('POST /network', { mode: 'down', match: '/food/menu' });
  await fill(page, '2030-01-01', { Breakfast: 'a', Lunch: 'b', Dinner: 'c' });
  await page.getByRole('button', { name: 'Add Menu' }).click();
  await saw(page, /^Error:/);
  await page.goto(`${stack.panel}/admin/food/updateMenu.html?date=${world.today}`);
  await expect(page.locator('#alert')).toContainText('Something went wrong');
  await page.goto(`${stack.panel}/admin/food/updateMenu.html`);
  await expect(page.locator('#alert')).toHaveText('No date selected.');
  await stack.control('POST /network', { mode: 'up' });
  await page.goto(`${stack.panel}/admin/food/updateMenu.html?date=2019-01-01`);
  await expect(page.locator('#alert')).toHaveText('No menu found for the given date.');
});

test('only food staff can change the menu', async ({ api, db, world, watched }) => {
  const body = { date: world.today, breakfast: 'x', lunch: 'x', dinner: 'x' };
  for (const role of ['gateAdmin', 'officeAdmin', 'foodPlateAdmin']) {
    for (const [method, path] of [['POST', '/admin/food/menu'], ['PUT', '/admin/food/menu'], ['DELETE', `/admin/food/menu?date=${world.today}`]]) {
      expect((await api(method, path, method === 'DELETE' ? null : body, role)).status, `${role} ${method}`).toBe(401);
    }
  }
  expect((await menuOn(db, world.today))[0].breakfast).not.toBe('x');
});
