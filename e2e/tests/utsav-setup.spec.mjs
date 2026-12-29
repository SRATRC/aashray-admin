// Creating and editing an Utsav and its packages.
import { test, expect, saw } from '../test.mjs';
import { day, pencil, pick, row } from './utsav.helpers.mjs';

const form = async (page, f) => {
  await page.getByLabel('Name:', { exact: true }).fill(f.name);
  await pick(page, 'Start Date:', day(f.from));
  await pick(page, 'End Date:', day(f.to));
  await page.getByLabel('Total Seats:').fill('80');
  await page.getByLabel('Comments:').fill('bring a mat');
  await page.getByLabel('Location:').fill(f.location || 'Research Centre');
  if (f.link) await page.getByLabel('WhatsApp Group Link:').fill(f.link);
  await pick(page, 'Registration Deadline:', day(f.deadline));
  await page.getByRole('button', { name: 'Create Utsav' }).click();
};

const packageRow = async (tr, name, from, to, amount) => {
  await tr.locator('.pkg-name').fill(name);
  await tr.locator('.pkg-start').fill(day(from));
  await tr.locator('.pkg-end').fill(day(to));
  await tr.locator('.pkg-amount').fill(String(amount));
};

test('staff create a Research Centre Utsav with two packages and see it on the list', async ({ staff, db }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/index.html');
  await page.locator('a[href*="createUtsav"]').click();
  await form(page, { name: 'Vasant Utsav', from: 70, to: 73, deadline: 60, link: 'https://chat.whatsapp.com/VasantInvite1' });
  await saw(page, 'Success: Created Utsav');

  await expect(page).toHaveURL(/createPackage\.html\?utsavId=/);
  await expect(page.locator('#utsav_name')).toHaveValue('Vasant Utsav');
  const rows = page.locator('#packageTableBody tr');
  await packageRow(rows.nth(0), 'All four days', 70, 73, 3500);
  await rows.nth(0).locator('.pkg-starting-meal').selectOption(['lunch', 'dinner']);
  await rows.nth(0).locator('.pkg-ending-meal').selectOption(['breakfast']);
  await page.getByRole('button', { name: '+ Add Package' }).click();
  await packageRow(rows.nth(1), 'One day', 71, 71, 900);
  await expect(rows.nth(1).locator('.pkg-ending-meal')).toBeHidden();
  await page.getByRole('button', { name: '+ Add Package' }).click();
  await rows.nth(2).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Create Packages' }).click();
  await saw(page, 'Packages created successfully');

  await expect(page).toHaveURL(/fetchAllUtsav/);
  await expect(row(page, 'Vasant Utsav')).toContainText('80');
  const [u] = await db("SELECT * FROM utsav_db WHERE name = 'Vasant Utsav'");
  expect(u).toMatchObject({ total_seats: 80, available_seats: 80, status: 'open', location: 'Research Centre' });
  expect(await db('SELECT name, amount, starting_meal, ending_meal FROM utsav_packages_db WHERE utsavid = ? ORDER BY id', [u.id])).toEqual([
    { name: 'All four days', amount: 3500, starting_meal: ['lunch', 'dinner'], ending_meal: ['breakfast'] },
    { name: 'One day', amount: 900, starting_meal: null, ending_meal: null }
  ]);
  // Rooms cannot be booked over the Utsav, and the short link and group lookup are set up.
  expect(await db("SELECT DATE_FORMAT(checkin,'%Y-%m-%d') i, DATE_FORMAT(checkout,'%Y-%m-%d') o FROM blockdates WHERE comments = 'Vasant Utsav'")).toEqual([
    { i: day(70), o: day(74) }
  ]);
  expect((await db('SELECT target_url FROM short_links WHERE slug = ?', [`u${u.id}`]))[0].target_url).toContain('VasantInvite1');
  expect(await db("SELECT 1 FROM wa_group_jobs WHERE action = 'resolve_invite_link'")).toHaveLength(1);
});

test('the comments typed for a new Utsav are saved', async ({ staff, db }) => {
  test.fail(true, 'known: the server drops the Comments typed on Create Utsav.');
  const page = await staff('utsavAdmin', '/admin/utsav/createUtsav.html');
  await form(page, { name: 'Vasant Utsav', from: 70, to: 73, deadline: 60 });
  await saw(page, 'Created Utsav');
  expect(await db("SELECT comments FROM utsav_db WHERE name = 'Vasant Utsav'")).toEqual([{ comments: 'bring a mat' }]);
});

test('a second Utsav of the same name and day, or a late deadline, is refused', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/createUtsav.html');
  await form(page, { name: world.events.utsav.name, from: world.events.utsav.from, to: world.events.utsav.to, deadline: 20 });
  await saw(page, 'Error: Utsav Already Exists');
  await pick(page, 'Start Date:', day(70));
  await pick(page, 'End Date:', day(71));
  await pick(page, 'Registration Deadline:', day(70));
  await page.getByRole('button', { name: 'Create Utsav' }).click();
  await saw(page, 'Registration deadline must be before the start date');
  expect(await db('SELECT COUNT(*) n FROM utsav_db')).toEqual([{ n: 4 }]);
});

test('an Utsav that ends before it starts is refused', async ({ staff, db }) => {
  test.fail(true, 'known: Create Utsav accepts an end date before the start date.');
  const page = await staff('utsavAdmin', '/admin/utsav/createUtsav.html');
  await form(page, { name: 'Backwards Utsav', from: 72, to: 70, deadline: 60 });
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(0);
  expect(await db("SELECT 1 FROM utsav_db WHERE name = 'Backwards Utsav'")).toEqual([]);
});

test('packages that break the rules are refused, and an Utsav elsewhere has no meals', async ({ staff, db, world }) => {
  const page = await staff('admin', '/admin/utsav/createUtsav.html');
  await form(page, { name: 'Raj Utsav', from: 70, to: 72, deadline: 60, location: 'Rajnandgaon' });
  await saw(page, 'Created Utsav');
  await expect(page.locator('#packageTableBody tr')).toHaveCount(1);
  await expect(page.locator('.pkg-starting-meal')).toHaveCount(0);
  const rows = page.locator('#packageTableBody tr');
  const save = page.getByRole('button', { name: 'Create Packages' });

  await packageRow(rows.nth(0), 'Too long', 70, 75, 100);
  await save.click();
  await saw(page, 'dates must be within the Utsav dates');
  await packageRow(rows.nth(0), 'Backwards', 72, 70, 100);
  await save.click();
  await saw(page, 'end date cannot be before start date');
  await packageRow(rows.nth(0), 'Free', 70, 72, 0);
  await save.click();
  await saw(page, /All fields required|Invalid amount/);
  await packageRow(rows.nth(0), 'Twin', 70, 72, 100);
  await page.getByRole('button', { name: '+ Add Package' }).click();
  await packageRow(rows.nth(1), 'twin', 70, 72, 200);
  await save.click();
  await saw(page, 'Duplicate package names');
  await rows.nth(1).getByRole('button', { name: 'Remove' }).click();
  await rows.nth(0).getByRole('button', { name: 'Remove' }).click();
  await save.click();
  await saw(page, 'Please add at least one package');

  expect(await db("SELECT p.id FROM utsav_packages_db p JOIN utsav_db u ON u.id = p.utsavid WHERE u.name = 'Raj Utsav'")).toEqual([]);
  expect(await db("SELECT 1 FROM blockdates WHERE comments = 'Raj Utsav'")).toEqual([]);
});

test('staff change seats and dates of an Utsav from the list, and close and open it', async ({ staff, world, db, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('utsavAdmin', '/admin/utsav/fetchAllUtsav.html');
  const line = row(page, world.events.utsav.name);
  const edit = () => pencil(line, 'Edit Utsav');

  await edit();
  const box = page.locator('#utsavEditModal');
  await page.locator('#edit_utsav_total').fill('110');
  await box.getByRole('button', { name: 'Copy' }).click();
  await saw(page, 'Shortlink copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/go\/u1$/);
  await box.getByRole('button', { name: 'Update Utsav' }).click();
  await saw(page, 'Utsav updated successfully');
  await expect(line).toContainText('106');

  await edit();
  await page.locator('#edit_utsav_available').fill('7');
  await box.getByRole('button', { name: 'Update Utsav' }).click();
  await expect.poll(async () => (await db('SELECT total_seats t, available_seats a FROM utsav_db WHERE id = 1'))[0]).toEqual({ t: 110, a: 7 });

  await edit();
  await page.locator('#edit_utsav_end').fill(day(30));
  await box.getByRole('button', { name: 'Update Utsav' }).click();
  await saw(page, 'end_date cannot be before start_date');
  await page.locator('#closeUtsavModal').click();
  await expect(box).toBeHidden();

  const toggle = line.locator('.toggle-status');
  page.answer = false;
  await toggle.click();
  await expect(toggle).toHaveText('Close');
  await toggle.click();
  await saw(page, 'Success: Utsav status updated');
  await expect(toggle).toHaveText('Open');
  expect(await db('SELECT status FROM utsav_db WHERE id = 1')).toEqual([{ status: 'closed' }]);
  await toggle.click();
  await expect(toggle).toHaveText('Close');
});

test('moving an Utsav moves the days the Research Centre is closed for it', async ({ staff, world, db }) => {
  test.fail(true, 'known: editing Utsav dates leaves the closed room dates on the old days.');
  const page = await staff('utsavAdmin', '/admin/utsav/fetchAllUtsav.html');
  await pencil(row(page, world.events.utsav.name), 'Edit Utsav');
  await page.locator('#edit_utsav_start').fill(day(80));
  await page.locator('#edit_utsav_end').fill(day(84));
  await page.locator('#edit_utsav_deadline').fill(day(70));
  await page.getByRole('button', { name: 'Update Utsav' }).click();
  await saw(page, 'Utsav updated successfully');
  const [b] = await db("SELECT DATE_FORMAT(checkin,'%Y-%m-%d') i FROM blockdates WHERE comments = ?", [world.events.utsav.name]);
  expect(b.i).toBe(day(80));
});

test('staff add and edit packages from the Utsav list, without changing what members already owe', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/fetchAllUtsav.html');
  const name = page.getByRole('link', { name: world.events.utsav.name });
  await name.click();
  const list = page.locator('#packages-1');
  await expect(list).toContainText('Last Two Days');
  await name.click();
  await expect(list).toBeHidden();
  await name.click();

  await pencil(row(list, 'Whole Utsav'), 'Edit Package');
  await expect(page.locator('#edit_package_starting_meal')).toHaveValues(['breakfast', 'lunch', 'dinner']);
  await page.locator('#edit_package_amount').fill('4200');
  await page.locator('#edit_package_end').fill(day(34));
  await expect(page.locator('#edit_package_ending_meal')).toBeHidden();
  await page.locator('#edit_package_end').fill(day(38));
  await page.locator('#edit_package_ending_meal').selectOption(['lunch']);
  await page.getByRole('button', { name: 'Update Package' }).click();
  await saw(page, 'Package updated successfully');
  await expect(row(list, 'Whole Utsav')).toContainText('4200');
  expect(await db('SELECT amount, ending_meal FROM utsav_packages_db WHERE id = 1')).toEqual([{ amount: 4200, ending_meal: ['lunch'] }]);
  expect(await db('SELECT amount FROM transactions WHERE bookingid = ?', [world.bookings.hetalUtsav])).toEqual([{ amount: 4000 }]);

  await pencil(row(list, 'Whole Utsav'), 'Edit Package');
  await page.locator('#closePackageModal').click();

  await list.getByRole('button', { name: '+ Add More Packages' }).click();
  const rows = page.locator('#bulkPackageTable tbody tr');
  await page.getByRole('button', { name: '+ Row' }).click();
  await rows.nth(1).getByRole('button', { name: 'X' }).click();
  await packageRow(rows.nth(0), 'Whole Utsav', 35, 35, 500);
  await page.getByRole('button', { name: 'Save Packages' }).click();
  await saw(page, 'already exists for this Utsav');
  await packageRow(rows.nth(0), 'Second day', 35, 35, 500);
  await page.getByRole('button', { name: 'Save Packages' }).click();
  await saw(page, 'Packages added');
  await expect(list).toContainText('Second day');

  await list.getByRole('button', { name: '+ Add More Packages' }).click();
  await page.locator('#closeBulkModal').click();
  await expect(page.locator('#bulkPackageModal')).toBeHidden();
});

test('a package edit cannot set a negative price or dates outside the Utsav', async ({ staff, world, db }) => {
  test.fail(true, 'known: editing a package accepts a negative price and dates outside the Utsav.');
  const page = await staff('utsavAdmin', '/admin/utsav/fetchAllUtsav.html');
  await page.getByRole('link', { name: world.events.utsav.name }).click();
  await pencil(row(page.locator('#packages-1'), 'Whole Utsav'), 'Edit Package');
  await page.locator('#edit_package_amount').fill('-4000');
  await page.locator('#edit_package_end').fill(day(90));
  await page.getByRole('button', { name: 'Update Package' }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect((await db('SELECT amount FROM utsav_packages_db WHERE id = 1'))[0].amount).toBe(4000);
});

test('the older package list and edit pages still save', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/fetchAllPackage.html');
  await expect(row(page, 'Last Two Days')).toContainText(world.events.utsav.name);
  await expect(page.locator('tbody')).not.toContainText(world.events.utsavPast.name);
  await row(page, 'Last Two Days').getByRole('link', { name: 'Edit' }).click();
  await expect(page.locator('#name')).toHaveValue('Last Two Days');
  await page.locator('#amount').fill('1750');
  await page.locator('#end_date').fill(day(37));
  await expect(page.locator('#ending_meal')).toBeHidden();
  await page.locator('#saveButton').click();
  await saw(page, 'Utsav Package details updated successfully!');
  await expect(page).toHaveURL(/fetchAllUtsav/);
  expect(await db('SELECT amount FROM utsav_packages_db WHERE id = 2')).toEqual([{ amount: 1750 }]);
});

test('the older Utsav edit page shows the short link and saves or says why not', async ({ staff, db, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('utsavAdmin', '/admin/utsav/updateUtsav.html?id=1');
  await expect(page.locator('#total_seats')).toHaveValue('100');
  await page.locator('#copy_shortlink_btn').click();
  await saw(page, 'Shortlink copied');
  await page.locator('#end_date').fill(day(20));
  await page.locator('#saveButton').click();
  await saw(page, 'end_date cannot be before start_date');
  await page.locator('#end_date').fill(day(38));
  await page.locator('#comments').fill('new note');
  await page.locator('#saveButton').click();
  await saw(page, 'Utsav details updated successfully!');
  await expect(page).toHaveURL(/fetchAllUtsav/);
});
