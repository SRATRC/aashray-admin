// The kitchen's daily report, the lists behind each number, its downloads, and the Utsav fasting and vendor summaries.
import fs from 'node:fs';
import { test, expect, saw } from '../test.mjs';

const REPORT = '/admin/food/foodReport.html';
const day = (world, n) => new Date(Date.parse(world.today) + n * 864e5).toISOString().slice(0, 10);
const line = (page, meal) => page.locator(`#${meal}ReportTable tr`);
const cells = (page, meal, n = 0) => line(page, meal).nth(n).locator('td');
const lunchIssued = async (db, cardno, date) =>
  (await db('SELECT lunch_plate_issued AS l FROM food_db WHERE cardno = ? AND date = ?', [cardno, date]))[0].l;

async function csv(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: file.suggestedFilename(), text: fs.readFileSync(await file.path(), 'utf8') };
}

/** The list of members behind one number of the report. */
async function members(staff, stack, date, issuedOnly = '0', meal = 'lunch') {
  const page = await staff('foodAdmin', null);
  await page.goto(`${stack.panel}/admin/food/issuedPlateReport.html?date=${date}&meal=${meal}&is_issued=${issuedOnly}`);
  return page;
}
const person = (page, who) => page.locator('#reportTableBody tr').filter({ hasText: who.phone });

test('the report adds up members and guests for today, and can leave Utsav days out', async ({ staff, world }) => {
  const page = await staff('foodAdmin', REPORT);
  await expect(page.locator('#reportTitle')).toContainText('Food Report');
  await expect(cells(page, 'breakfast').nth(1)).toHaveText('3 (1) M + 0 G = 3');
  await expect(cells(page, 'lunch').nth(1)).toHaveText('4 (1) M + 10 G = 14');
  await expect(cells(page, 'dinner').nth(2)).toHaveText('0 M + 0 G = 0');
  await expect(cells(page, 'lunch').nth(3)).toHaveText('4 M + 10 G = 14');
  await expect(line(page, 'lunch').last().locator('td')).toHaveText(['TOTAL', '14', '0', '14', '0']);
  await expect(page.locator('#highteaReportTable tr').first().locator('td').nth(2)).toHaveText('1');

  await page.getByLabel('Ignore event dates').check();
  await page.getByRole('button', { name: 'Load Report' }).click();
  await expect(page.locator('#reportTitle')).toContainText('(excl. events)');
  await expect(line(page, 'lunch')).toHaveCount(1); // today is inside an Utsav, so only the totals are left
  await expect(line(page, 'lunch').locator('td')).toHaveText(['TOTAL', '0', '0', '0', '0']);
  await page.getByRole('button', { name: 'Yesterday' }).click();
  await page.waitForURL(`**start_date=${day(world, -1)}**ignore_events=true`);
});

test('staff move between days and download what they see', async ({ staff, world }) => {
  const page = await staff('foodAdmin', REPORT);
  await page.getByRole('button', { name: 'Yesterday' }).click();
  await page.waitForURL(`**start_date=${day(world, -1)}**`);
  await expect(cells(page, 'lunch').nth(2)).toHaveText('1 M + 0 G = 1');
  await expect(cells(page, 'dinner').nth(3)).toHaveText('1 M + 0 G = 1');
  await expect(cells(page, 'lunch').nth(4)).toContainText('42');
  await page.getByRole('button', { name: 'Today' }).click();
  await page.waitForURL(`**start_date=${world.today}**`);

  await page.getByLabel('Start Date:').fill(day(world, -1));
  await page.getByRole('button', { name: 'Load Report' }).click();
  await expect(line(page, 'lunch')).toHaveCount(3);
  await expect(line(page, 'lunch').last().locator('td')).toHaveText(['TOTAL', '15', '1', '14', '42']);
  const file = await csv(page, page.getByRole('button', { name: 'Download CSV' }));
  expect(file.name).toBe(`food_report_${day(world, -1)}_to_${world.today}.csv`);
  const lunch = file.text.split('\n').filter((row) => row.startsWith('"TOTAL"'))[1];
  expect(lunch.replaceAll('"', '').split(',')).toEqual(['TOTAL', '', '', '15', '1', '0', '1', '4', '10', '14', '42']);
  expect(file.text).toContain('Tea / Coffee');

  await cells(page, 'lunch', 0).nth(4).getByRole('link').click();
  await page.waitForURL(`**/plateCount.html?date=${day(world, -1)}`);
});

test('a report that cannot load says so', async ({ staff, stack }) => {
  test.fail(true, 'known: a food report that cannot load shows nothing at all, not even an error');
  const page = await staff('foodAdmin', null);
  await stack.control('POST /network', { mode: 'down', match: '/food/report' });
  await page.goto(`${stack.panel}${REPORT}`);
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  await expect(page.getByText('Failed to fetch')).toBeVisible({ timeout: 2000 });
});

test('from the no-show number staff serve one person, then everyone still waiting', async ({ staff, world, db }) => {
  const { vikram, hetal, chirag, rohan } = world.people;
  const page = await staff('foodAdmin', REPORT);
  await cells(page, 'lunch').nth(3).getByRole('link').first().click();
  await expect(page.locator('#reportTitle')).toContainText('No Show Report');
  await expect(page.locator('#reportTableBody tr')).toHaveCount(4);
  const bulk = page.getByRole('button', { name: 'Issue Selected Plates' });
  await bulk.click();
  await expect(page.locator('#alertBox')).toHaveText('Please select at least one person');

  await person(page, hetal).getByRole('link', { name: 'Issue Plate' }).click();
  await expect(page.locator('#alertBox')).toHaveText(`Plate issued for ${hetal.name}`);
  await expect(person(page, hetal)).toContainText('✓ Issued');
  expect(await lunchIssued(db, hetal.cardno, world.today)).toBe(1);

  await page.locator('#selectAll').check();
  page.answer = false;
  await bulk.click();
  await saw(page, 'Issue plates for 3 people?');
  expect(await lunchIssued(db, vikram.cardno, world.today)).toBe(0);
  await bulk.click();
  await expect(page.locator('#alertBox')).toHaveText('3 plates issued successfully');
  for (const who of [vikram, chirag, rohan]) expect(await lunchIssued(db, who.cardno, world.today)).toBe(1);
});

test('if someone was served meanwhile, the whole selection is refused and nobody is marked', async ({ staff, stack, world, db }) => {
  const { vikram, hetal } = world.people;
  const page = await members(staff, stack, world.today);
  await person(page, vikram).getByRole('checkbox').check();
  await person(page, hetal).getByRole('checkbox').check();
  await db('UPDATE food_db SET lunch_plate_issued = 1 WHERE cardno = ? AND date = ?', [hetal.cardno, world.today]);
  await page.getByRole('button', { name: 'Issue Selected Plates' }).click();
  await expect(page.locator('#alertBox')).toHaveText('Plate for lunch already issued');
  expect(await lunchIssued(db, vikram.cardno, world.today)).toBe(0);
  await person(page, hetal).getByRole('link', { name: 'Issue Plate' }).click();
  await expect(page.locator('#alertBox')).toHaveText('Plate for lunch already issued');
});

test('"select all" serves only the people the search shows', async ({ staff, stack, world }) => {
  test.fail(true, 'known: "select all" also picks people hidden by the search box, so they are marked as served');
  const page = await members(staff, stack, world.today);
  await page.getByPlaceholder('Search...').fill(world.people.hetal.name);
  await expect(page.locator('#reportTableBody tr').filter({ visible: true })).toHaveCount(1);
  await page.locator('#selectAll').check();
  await page.getByRole('button', { name: 'Issue Selected Plates' }).click();
  await saw(page, 'Issue plates for 1 people?');
});

test('lists of past, served and future meals offer only what makes sense', async ({ staff, stack, world }) => {
  const { vikram } = world.people;
  const page = await members(staff, stack, day(world, -1), '1');
  await expect(page.locator('#reportTitle')).toContainText('Issued Food Plate Report');
  await expect(person(page, vikram)).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Issue Plate' })).toHaveCount(0);
  await page.goto(`${stack.panel}/admin/food/issuedPlateReport.html?date=${day(world, 1)}&meal=lunch&is_issued=0`);
  await expect(page.locator('#reportTableBody tr')).not.toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Issue Plate' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Issue Selected Plates' })).toBeHidden();
  await page.goto(`${stack.panel}/admin/food/issuedPlateReport.html`);
  await expect(page.locator('#alertBox')).toHaveText('Invalid report parameters');
  await stack.control('POST /network', { mode: 'down', match: 'report_details' });
  await page.goto(`${stack.panel}/admin/food/issuedPlateReport.html?date=${world.today}&meal=lunch`);
  await expect(page.locator('#alertBox')).toContainText('Failed to fetch');
});

test('staff correct the plates served to a group, never beyond what was booked', async ({ staff, world, db, stack }) => {
  const { rohan } = world.people;
  const served = async () => (await db('SELECT lunch_plate_issued AS n FROM bulk_food_booking WHERE cardno = ? AND date = ?', [rohan.cardno, world.today]))[0].n;
  const page = await staff('foodAdmin', REPORT);
  await cells(page, 'lunch').nth(3).getByRole('link').nth(1).click();
  const row = page.locator('#guestReportTableBody tr').filter({ hasText: 'RC' });
  await expect(row.locator('td').nth(5)).toHaveText('10');
  const plus = row.getByRole('button', { name: '+' });
  const minus = row.getByRole('button', { name: '-' });
  await plus.click();
  await expect(row.locator('td').nth(7)).toHaveText('9');
  await plus.click();
  await expect(row.locator('td').nth(7)).toHaveText('8');
  await minus.click();
  await expect(row.locator('td').nth(7)).toHaveText('9');
  expect(await served()).toBe(1);
  await db('UPDATE bulk_food_booking SET lunch = 1 WHERE cardno = ? AND date = ?', [rohan.cardno, world.today]);
  await plus.click();
  await saw(page, /Cannot issue more than 1/);
  expect(await served()).toBe(1);
  await stack.control('POST /network', { mode: 'down', match: 'update_plate_issued' });
  await minus.click();
  await saw(page, 'Something went wrong while updating.');
  await stack.control('POST /network', { mode: 'down', match: 'report_details_guests' });
  await page.reload();
  await saw(page, 'Something went wrong while fetching data.');
});

// ---- Utsav fasting and vendors ----

async function form(db, id, title, fields, responses, eventId = 3) {
  await db('DELETE FROM custom_form_responses WHERE form_id = ?', [id]);
  await db('DELETE FROM custom_forms WHERE id = ?', [id]);
  await db(`INSERT INTO custom_forms (id, title, dept_name, slug, status, createdBy, authType, event_id, fields, isPublic, limitOneResponse, allowEdit, showProgressBar, createdAt, updatedAt)
            VALUES (?, ?, 'Raj Sharan', ?, 'active', 'admin', 'mobno', ?, ?, 1, 0, 0, 1, NOW(), NOW())`, [id, title, `e2e-${id}`, eventId, JSON.stringify(fields)]);
  for (const [cardno, answer, at] of responses) {
    await db('INSERT INTO custom_form_responses (form_id, cardno, responses, submittedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, NOW(), NOW())',
      [id, cardno, JSON.stringify(answer), at ?? new Date().toISOString().slice(0, 19).replace('T', ' ')]);
  }
}

test('during an Utsav the report shows who is fasting, and downloads it', async ({ staff, world, db, stack }) => {
  const { chirag, kishor, asha } = world.people;
  const page = await staff('foodAdmin', null);
  const pick = (choice) => ({ tapascharya_matrix: { [world.today]: choice } });
  // asha has no Utsav booking, so their answer does not count
  await form(db, 9, 'Diwali Tapascharya', [{ id: 'tapascharya_matrix', type: 'grid_radio', label: 'Tapascharya' }],
    [[chirag.cardno, pick('Aayambil')], [kishor.cardno, pick('Upvaas')], [asha.cardno, pick('Upvaas')]]);
  await page.goto(`${stack.panel}${REPORT}`);
  await expect(cells(page, 'lunch').nth(1)).toContainText('Aayambil: 1');
  await page.getByRole('button', { name: 'Tapascharya Summary' }).click();
  const summary = page.locator('#tappModalTableBody tr');
  await expect(summary.locator('td').nth(1)).toHaveText('1');
  await expect(summary.locator('td').nth(2)).toContainText('1 (1 Dir + 0 Ras)');
  const file = await csv(page, page.locator('#downloadTappCSVBtn'));
  expect(file.name).toContain('tapascharya_report_');
  expect(file.text.split('\n').at(-1).replaceAll('"', '').split(',').slice(1, 4)).toEqual(['1', '1', '1']);
  await page.locator('#closeTappModalBtn').click();
  await expect(page.locator('#tappModal')).toBeHidden();
  const whole = await csv(page, page.locator('#btnDownload'));
  expect(whole.text).toContain('Tapascharya (Tapp) Breakdown');
  await page.getByRole('button', { name: 'Tapascharya Summary' }).click();
  await page.locator('#tappModal').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#tappModal')).toBeHidden();
});

test('the vendors\' meals are summed per kitchen and department, latest answer only', async ({ staff, world, db, stack }) => {
  const page = await staff('foodAdmin', null);
  const fields = [
    { id: 'dept', type: 'text', label: 'Name of Department' }, { id: 'kitchen', type: 'radio', label: 'Kitchen' },
    { id: 'food', type: 'grid_number', label: 'Food requirements per meal' }, { id: 'notes', type: 'text', label: 'Remarks' }
  ];
  const answer = (dept, kitchen, lunch, notes = '') => ({ dept, kitchen, food: { [world.today]: { Breakfast: '1', Lunch: String(lunch), Dinner: '0' } }, notes });
  await form(db, 1, 'Vendor Registration', fields, [
    [world.people.asha.cardno, answer('Sound', 'Main Kitchen', 99), '2020-01-01 00:00:00'],
    [world.people.dev.cardno, answer('Sound', 'Main Kitchen', 4, '<b>no onion</b>')],
    [world.people.leela.cardno, answer('Lights', 'K1 Kitchen', 3)]
  ]);
  await page.goto(`${stack.panel}${REPORT}`);
  await page.getByRole('button', { name: 'Vendor Food' }).click();
  await expect(page.locator('#vendorMainKitchenStats')).toContainText('L: 4');
  await expect(page.locator('#vendorOtherKitchenStats')).toContainText('L: 3');
  await expect(page.locator('#vendorDatesTableBody tr').last().locator('td')).toHaveText(['TOTAL', '1', '4', '0', '1', '3', '0', '2', '7', '0']);
  await page.locator('#tabVendorDepts').click();
  await expect(page.locator('#vendorFoodTableBody tr').filter({ hasText: 'Sound' })).toContainText('<b>no onion</b>');
  await page.locator('#tabVendorDates').click();
  await expect(page.locator('#vendorDatesTableBody')).toBeVisible();
  const file = await csv(page, page.locator('#downloadVendorCSVBtn'));
  expect(file.name).toContain('vendor_food_summary_');
  expect(file.text).toContain('"Lights","K1 Kitchen","1","3","0","4"');
  await page.locator('#closeVendorFoodModalBtn').click();
  await expect(page.locator('#vendorFoodModal')).toBeHidden();
  await page.getByRole('button', { name: 'Vendor Food' }).click();
  await page.locator('#vendorFoodModal').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#vendorFoodModal')).toBeHidden();
});
