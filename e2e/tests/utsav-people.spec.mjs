// Registering people for an Utsav, and the volunteers list.
import { test, expect, saw } from '../test.mjs';
import { download, row } from './utsav.helpers.mjs';

const rows = (page) => page.locator('#mumukshuTableBody tr');

async function fill(line, person, pkg) {
  await line.locator('[data-field="mobno"]').fill(person.phone);
  await line.locator('[data-field="mobno"]').press('Tab');
  if (pkg) await line.locator('[data-field="packageid"]').selectOption({ label: pkg });
}

const booked = (db, p, utsav = 1) =>
  db('SELECT status, packageid, arrival, carno, volunteer, other FROM utsav_booking WHERE cardno = ? AND utsavid = ?', [p.cardno, utsav]);

test('staff register two members from the Utsav report, who start on the waiting list', async ({ staff, world, db, sent }) => {
  const { asha, dev } = world.people;
  const page = await staff('utsavAdmin', '/admin/utsav/utsavReport.html?location=Research%20Centre');
  await row(page, world.events.utsav.name).locator('.row-toggle').click();
  await page.getByRole('link', { name: /Register Mumukshu/ }).filter({ visible: true }).click();
  await expect(page.locator('#utsavSelect')).toHaveValue('1');
  await expect(page.locator('#utsavSelect')).not.toContainText(world.events.utsavPast.name);
  const add = page.getByRole('button', { name: '+ Add Row' });

  await add.click();
  await add.click();
  await add.click();
  await rows(page).nth(1).getByRole('button', { name: 'Remove' }).click();
  await expect(rows(page).locator('td:first-child')).toHaveText(['1', '2']);
  await fill(rows(page).nth(0), asha, 'Whole Utsav');
  await expect(rows(page).nth(0).locator('[data-field="name"]')).toHaveValue(asha.name);
  await expect(rows(page).nth(0).locator('[data-field="cardno"]')).toHaveValue(asha.cardno);
  await rows(page).nth(0).locator('[data-field="arrival"]').selectOption('own');
  await rows(page).nth(0).locator('[data-field="carno"]').fill('MH01AB1234');
  await rows(page).nth(0).locator('[data-field="volunteer"]').selectOption({ label: 'Kitchen' });
  await rows(page).nth(0).locator('[data-field="other"]').fill('knee trouble');
  await fill(rows(page).nth(1), dev, 'Last Two Days');
  await page.locator('#utsavRegistrationForm [type="submit"]').click();
  await expect.poll(() => page.dialogs.length).toBe(1);

  await expect(page).toHaveURL(/utsavBookingslist\.html\?utsavId=1/);
  expect(await booked(db, asha)).toEqual([{ status: 'waiting', packageid: 1, arrival: 'own', carno: 'MH01AB1234', volunteer: 'kitchen', other: 'knee trouble' }]);
  expect(await booked(db, dev)).toMatchObject([{ status: 'waiting', packageid: 2 }]);
  expect(await db('SELECT 1 FROM transactions t JOIN utsav_booking b ON b.bookingid = t.bookingid WHERE b.cardno IN (?, ?)', [asha.cardno, dev.cardno])).toEqual([]);
  expect((await db('SELECT available_seats a FROM utsav_db WHERE id = 1'))[0].a).toBe(96);
  await expect.poll(async () => JSON.stringify(await sent())).toContain('asha@example.invalid');
});

test('after registering, staff land on a list that shows the people registered', async ({ staff, world }) => {
  test.fail(true, 'known: registration opens the unpaid list, but the new bookings are on the waiting list.');
  const page = await staff('utsavAdmin', '/admin/utsav/utsavRegistration.html?utsavId=1');
  await page.getByRole('button', { name: '+ Add Row' }).click();
  await fill(rows(page).nth(0), world.people.asha, 'Whole Utsav');
  await expect(rows(page).nth(0).locator('[data-field="cardno"]')).not.toHaveValue('');
  await page.locator('#utsavRegistrationForm [type="submit"]').click();
  await expect(page).toHaveURL(/utsavBookingslist/);
  await expect(row(page, world.people.asha.name)).toBeVisible({ timeout: 3000 });
});

test('registration refuses empty rows, a missing package and a second booking', async ({ staff, world, db }) => {
  const page = await staff('admin', '/admin/utsav/utsavRegistration.html');
  const add = page.getByRole('button', { name: '+ Add Row' });
  const submit = page.locator('#utsavRegistrationForm [type="submit"]');
  await expect(add).toBeDisabled();
  await page.locator('#utsavSelect').selectOption({ label: world.events.utsav.name });
  await add.click();
  await submit.click();
  await saw(page, 'Please add at least one valid row');
  await fill(rows(page).nth(0), world.people.hetal);
  await expect(rows(page).nth(0).locator('[data-field="cardno"]')).toHaveValue(world.people.hetal.cardno);
  await submit.click();
  await saw(page, 'Each row must have Card/Mobile and a Package');
  await rows(page).nth(0).locator('[data-field="packageid"]').selectOption({ label: 'Whole Utsav' });
  await submit.click();
  await saw(page, /Error: .*already/i);
  expect(await booked(db, world.people.hetal)).toHaveLength(1);
  await add.click();
  await rows(page).nth(0).getByRole('button', { name: 'Remove' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).locator('td').first()).toHaveText('1');
  await page.locator('#utsavSelect').selectOption('');
  await expect(rows(page)).toHaveCount(0);
  await expect(add).toBeDisabled();
});

test('Rajnandgaon Utsav staff can register a member from the page offered to them', async ({ staff, world, allow }) => {
  test.fail(true, 'known: the Rajnandgaon Utsav role can open registration but is refused the card lookup and the booking.');
  allow({ page: /401|Unauthorized/ });
  const page = await staff('utsavAdminRaj', '/admin/utsav/utsavRegistration.html?utsavId=1');
  await page.getByRole('button', { name: '+ Add Row' }).click();
  await fill(rows(page).nth(0), world.people.asha, 'Whole Utsav');
  await expect(rows(page).nth(0).locator('[data-field="name"]')).toHaveValue(world.people.asha.name, { timeout: 3000 });
});

const volunteers = '/admin/utsav/utsavVolunteers.html?utsavId=1';

test('staff open the volunteers from the report, filter by package and download', async ({ staff, world }) => {
  const { hetal, leela } = world.people;
  const page = await staff('utsavAdmin', '/admin/utsav/utsavReport.html?location=Research%20Centre');
  await row(page, world.events.utsav.name).locator('a[href*="utsavVolunteers"]').click();
  await expect(page.locator('#utsavTable tbody tr')).toHaveCount(2);
  await expect(page.locator('#utsavTable tbody tr').first()).toContainText(leela.name);
  await expect(row(page, leela.name)).toContainText('kitchen');
  await page.getByPlaceholder('Search...').fill('hetal');
  await expect(page.locator('#utsavTable tbody tr:visible')).toHaveCount(1);
  await page.getByPlaceholder('Search...').fill('');

  const all = await download(page, page.getByRole('button', { name: 'Download All Registrations' }));
  expect(all.name).toBe('utsav_all_packages.xlsx');
  expect(all.first.map((r) => r.name).sort()).toEqual([hetal.name, leela.name].sort());
  await page.locator('#packageFilter').selectOption({ label: 'Whole Utsav (2)' });
  const one = await download(page, page.getByRole('button', { name: 'Download This Package Registrations' }));
  expect(one.name).toBe('package_filtered.xlsx');
  expect(one.first).toHaveLength(2);
  await page.locator('#packageFilter').selectOption('all');
});

test('the volunteers centre summary counts people under their centre', async ({ staff }) => {
  test.fail(true, 'known: the volunteers centre summary shows everyone as "Unknown".');
  const page = await staff('utsavAdmin', volunteers);
  await page.getByRole('button', { name: 'Center-wise Summary' }).click();
  await expect(row(page.locator('#centerSummaryModal'), 'Mumbai')).toContainText('2', { timeout: 3000 });
});

test('the centre summary opens, and an Utsav with no volunteers says so', async ({ staff }) => {
  const page = await staff('utsavAdminReadOnly', volunteers);
  await page.getByRole('button', { name: 'Center-wise Summary' }).click();
  await expect(page.locator('#centerSummaryTableContainer')).toContainText('2');
  await page.goto(page.url().replace('utsavId=1', 'utsavId=2'));
  await expect(page.getByText('No bookings available.')).toBeVisible();
});
