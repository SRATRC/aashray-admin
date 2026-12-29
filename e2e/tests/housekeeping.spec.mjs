// Housekeeping: the deep cleaning tracker for flats and the extra bedding list for an Utsav.
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const TRACKER = '/admin/housekeeping/index.html';
const BEDS = '/admin/maintenance/extraBedsReport.html';
const OWNER = '0002945690'; // one of the cards that gets cleaning messages

const row = (page, flat) => page.getByRole('row').filter({ hasText: `Flat ${flat}` });
const cells = async (page, flat) => (await row(page, flat).locator('td').allInnerTexts()).map((t) => t.trim());
const flats = (db) => db('SELECT flatno, deep_cleaning_interval AS days, DATEDIFF(NOW(), last_deep_cleaning) AS ago, deep_cleaning_history AS history FROM flatdb ORDER BY flatno, owner');

async function sheets(page, button) {
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  const book = XLSX.readFile(await file.path());
  return { name: file.suggestedFilename(), ...Object.fromEntries(book.SheetNames.map((s) => [s, XLSX.utils.sheet_to_json(book.Sheets[s])])) };
}

/** Gives flat 101 a second owner who is on the list that receives messages. */
async function messagedOwner(db, world, name) {
  const columns = (await db('SHOW COLUMNS FROM card_db')).filter((c) => !c.Extra.includes('auto_increment') && !c.Extra.includes('GENERATED')).map((c) => c.Field);
  const mine = { cardno: OWNER, issuedto: name, mobno: '9812345678', email: 'owner@example.invalid' };
  await db(
    `INSERT INTO card_db (${columns.map((c) => `\`${c}\``)}) SELECT ${columns.map((c) => (c in mine ? `:${c}` : `\`${c}\``))} FROM card_db WHERE cardno = '${world.people.nitin.cardno}'`,
    mine
  );
  await db("INSERT INTO flatdb (flatno, owner, last_deep_cleaning, deep_cleaning_interval, updatedBy) SELECT 101, ?, last_deep_cleaning, 90, 'E2E' FROM flatdb WHERE flatno = 101 LIMIT 1", [OWNER]);
}

async function tracker(staff, role = 'housekeepingAdmin') {
  const page = await staff(role, TRACKER);
  await expect(row(page, 101)).toBeVisible();
  return page;
}

test('the tracker shows what is overdue, filters and searches, and exports the same rows', async ({ staff, db }) => {
  const page = await tracker(staff);
  expect((await cells(page, 101)).slice(2, 8)).toEqual(['No Owner', expect.any(String), '90 ✎', expect.any(String), '-10', 'Overdue']);
  expect((await cells(page, 102)).slice(6, 8)).toEqual(['80', 'Cleaned']);

  await page.getByText('Overdue', { exact: true }).first().click();
  await expect(row(page, 102)).toHaveCount(0);
  await expect(row(page, 101)).toBeVisible();
  await page.getByText('Cleaned', { exact: true }).first().click();
  await expect(row(page, 101)).toHaveCount(0);
  await page.getByText('Due Soon (<10 days)').click();
  await expect(page.getByText('No matching records found.')).toBeVisible();
  await page.getByRole('button', { name: 'Export Excel' }).click();
  await saw(page, /No data to export/);
  await page.getByText('All Statuses').click();

  await page.getByPlaceholder('Search flat number, owners...').fill('102');
  await expect(row(page, 101)).toHaveCount(0);
  const file = await sheets(page, page.getByRole('button', { name: 'Export Excel' }));
  expect(file.name).toMatch(/^deep_cleaning_report_\d{4}-\d\d-\d\d\.xlsx$/);
  expect(file.Housekeeping).toEqual([
    expect.objectContaining({ 'Flat/Room No': 'Flat 102', 'Owners (Whitelisted)': 'No Owner', 'Cleaning Interval': '90 Days', 'Days Remaining': '80 Days', Status: 'Cleaned' })
  ]);
  expect((await flats(db)).map((f) => f.ago)).toEqual([100, 10, 10]);
});

test('staff change how often a flat is cleaned, and a number of days that makes no sense is refused', async ({ staff, db }) => {
  const page = await tracker(staff);
  const days = page.getByRole('spinbutton');
  await row(page, 102).getByTitle('Edit Interval').click();
  await days.fill('15');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(days).toBeHidden();

  await row(page, 102).getByTitle('Edit Interval').click();
  await expect(days).toHaveValue('90');
  for (const bad of ['', '0', '-3']) {
    page.dialogs.length = 0;
    await days.fill(bad);
    await page.getByRole('button', { name: 'Save' }).click();
    await saw(page, /valid number of days/);
  }
  expect((await flats(db)).map((f) => f.days)).toEqual([90, 90, 90]);

  await days.fill('15');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, /Interval updated successfully/);
  await expect.poll(async () => (await cells(page, 102)).slice(6, 8)).toEqual(['5', 'Due Soon']);
  await page.getByText('Due Soon (<10 days)').click();
  await expect(row(page, 101)).toHaveCount(0);
  await expect(row(page, 102)).toBeVisible();
  expect((await flats(db)).map((f) => f.days)).toEqual([90, 15, 15]);
});

test('marking a flat done records who did it and messages only the listed owner, once staff say yes', async ({ staff, db, sent, world }) => {
  await messagedOwner(db, world, world.people.tricky.name);
  const page = await tracker(staff);
  await expect(row(page, 101)).toContainText(`${world.people.tricky.name} (9812345678)`);
  await page.getByPlaceholder('Search flat number, owners...').fill(world.people.tricky.name.slice(0, 5));
  await expect(row(page, 102)).toHaveCount(0);
  await expect(row(page, 101).getByTitle('View History')).toHaveCount(0);

  page.answer = false;
  await row(page, 101).getByTitle('Mark Done').click();
  await saw(page, /mark Flat 101 as deep cleaned/);
  expect((await flats(db))[0].ago).toBe(100);
  expect((await sent()).whatsapp).toEqual([]);

  await row(page, 101).getByTitle('Mark Done').click();
  await saw(page, /Successfully marked Flat 101 as cleaned! Sent WhatsApp alerts to 1 owner/);
  await expect.poll(async () => (await cells(page, 101)).slice(6, 8)).toEqual(['90', 'Cleaned']);
  const [first] = await flats(db);
  expect(first.ago).toBe(0);
  expect(first.history).toEqual([expect.objectContaining({ cleaned_by: 'housekeepingAdmin' })]);
  const { whatsapp } = await sent();
  expect(whatsapp.map((m) => [m.to, m.template])).toEqual([[expect.stringContaining('9812345678'), 'maintenance_request_closed']]);

  await row(page, 101).getByTitle('View History').click();
  await expect(page.getByRole('cell', { name: 'housekeepingAdmin' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('cell', { name: 'housekeepingAdmin' })).toBeHidden();
});

test('staff tick several flats and mark them done together', async ({ staff, db, sent }) => {
  const page = await tracker(staff, 'admin');
  const done = page.getByRole('button', { name: 'Mark Cleaned' });
  await done.click();
  await saw(page, /select at least one flat/);
  await page.locator('#selectAllCheckbox').check();
  page.answer = false;
  await done.click();
  await saw(page, /mark 2 selected flat/);
  expect((await flats(db)).map((f) => f.ago)).toEqual([100, 10, 10]);
  await done.click();
  await saw(page, /Successfully marked 2 flat\(s\) as cleaned!$/);
  await expect(page.getByTitle('View History')).toHaveCount(2);
  expect((await flats(db)).map((f) => f.ago)).toEqual([0, 0, 0]);
  expect((await sent()).whatsapp).toEqual([]);
});

test('when the server is down nothing changes and staff are told', async ({ staff, stack, db }) => {
  const page = await tracker(staff);
  await stack.control('POST /network', { mode: 'down', match: '/deep-cleaning' });
  await row(page, 101).getByTitle('Mark Done').click();
  await saw(page, /Error marking deep cleaning done/);
  await row(page, 101).getByTitle('Edit Interval').click();
  await page.getByRole('spinbutton').fill('30');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, /Error updating interval/);
  await expect(page.getByRole('spinbutton')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.locator('#selectAllCheckbox').check();
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Mark Cleaned' }).click();
  await saw(page, /Error marking deep cleaning done/);
  await page.reload();
  await expect(page.getByText(/Error loading housekeeping data/)).toBeVisible();
  await stack.control('POST /network', { mode: 'up' });
  expect((await flats(db)).map((f) => [f.days, f.ago])).toEqual([[90, 100], [90, 10], [90, 10]]);
});

test('other staff, expired sign-ins and bad requests cannot change the cleaning record', async ({ staff, stack, api, db }) => {
  await stack.control('POST /reset');
  const path = '/admin/maintenance/housekeeping/deep-cleaning';
  for (const role of ['roomAdmin', undefined]) {
    expect((await api('POST', `${path}/done`, { flatno: 101 }, role)).status).toBeGreaterThanOrEqual(401);
    expect((await api('POST', `${path}/interval`, { flatno: 101, interval: 1 }, role)).status).toBeGreaterThanOrEqual(401);
  }
  const ask = async (what, body) => (await api('POST', `${path}/${what}`, body, 'housekeepingAdmin')).status;
  expect(await ask('done', {})).toBe(400);
  expect(await ask('done', { flatno: 999 })).toBe(404);
  expect(await ask('interval', { flatno: 101 })).toBe(400);
  expect(await ask('interval', { flatno: 101, interval: 'soon' })).toBe(400);
  expect(await ask('interval', { flatno: 999, interval: 5 })).toBe(404);

  const page = await staff('roomAdmin', TRACKER);
  await expect(page).not.toHaveURL(/housekeeping/);
  const old = await staff('housekeepingAdmin', null, { token: 'expired' });
  await old.goto(stack.panel + TRACKER);
  await expect(old.getByText(/Error loading housekeeping data.*401/)).toBeVisible();
  expect((await flats(db)).map((f) => [f.days, f.ago])).toEqual([[90, 100], [90, 10], [90, 10]]);
});

/** One RC room with two floor beds for every Utsav, and flat residents who asked for bedding. */
async function bedding(db, world, answers = [['101', 1, 'Two quilts please', 'nitin']]) {
  await db(`INSERT INTO utsav_room_config (utsavid, room_group, property, is_inside_rc, floor, base_capacity, addl_capacity, gender_override, notes, createdAt, updatedAt)
    SELECT id, '19', 'RC_OAG', 1, 0, 2, 2, 'F', 'Near the lift', NOW(), NOW() FROM utsav_db`);
  await db(`INSERT INTO utsav_room_config (utsavid, room_group, property, is_inside_rc, floor, base_capacity, addl_capacity, createdAt, updatedAt)
    SELECT id, '50', 'RC_NAG', 1, 1, 2, 0, NOW(), NOW() FROM utsav_db`);
  await db(`INSERT INTO custom_forms (title, dept_name, fields, status, isPublic, authType, limitOneResponse, allowEdit, showProgressBar, showSubmitAnother, section1Action, themeColor, requireOtp, requireRegistration, event_id, createdAt, updatedAt)
    SELECT CONCAT('Flat host ', u.id), (SELECT dept_name FROM departments LIMIT 1), '[]', 'active', 1, 'cardno', 0, 0, 0, 1, 'next', '#000000', 0, 0, u.id, NOW(), NOW() FROM utsav_db u`);
  for (const [i, [flatno, beds, remarks, who]] of answers.entries()) {
    await db(`INSERT INTO custom_form_responses (form_id, cardno, responses, submittedAt, createdAt, updatedAt)
      SELECT id, ?, ?, NOW() - INTERVAL ? MINUTE, NOW(), NOW() FROM custom_forms`, [world.people[who].cardno, JSON.stringify({ flatno, extra_beddings_count: beds, remarks }), answers.length - i]);
  }
}

async function beds(staff, role = 'housekeepingAdmin') {
  const page = await staff(role, `${BEDS}?utsavid=1`);
  await expect(page.getByRole('cell', { name: 'Room 19' })).toBeVisible();
  return page;
}
const totals = (page) => page.locator('.kpi-val').allInnerTexts();

test('the extra bedding list adds up rooms and flats, and can be narrowed, exported and printed', async ({ staff, db, world }) => {
  await bedding(db, world, [['101', 1, 'Two quilts please', 'nitin'], ['102', 3, world.people.tricky.name, 'tricky']]);
  const page = await beds(staff);
  expect(await totals(page)).toEqual(['2', '4', '6']);
  await expect(page.getByRole('row').filter({ hasText: 'Room 19' })).toContainText(/OAG\s+GF\s+2\s+2\s+4[\s\S]*Near the lift/);
  await expect(page.getByText('Room 50')).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: world.people.nitin.name })).toContainText(/101[\s\S]*1\s+Two quilts please/);
  await expect(page.getByRole('row').filter({ hasText: '102' }).getByRole('cell').nth(1)).toHaveText(world.people.tricky.name);

  const search = page.getByPlaceholder('Search room, flat, building, owner, notes...');
  await search.fill('quilts');
  await expect(page.getByText('No RC rooms require extra floor beds.')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Two quilts' })).toBeVisible();
  await search.fill('lift');
  await expect(page.getByText('No resident flats have requested extra beddings.')).toBeVisible();
  await search.fill('');
  const section = page.getByRole('combobox').nth(1);
  await section.selectOption('Flats Only');
  await expect(page.getByRole('cell', { name: 'Room 19' })).toHaveCount(0);
  await section.selectOption('RC Rooms Only');
  await expect(page.getByRole('cell', { name: world.people.nitin.name })).toHaveCount(0);

  const file = await sheets(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('Housekeeping_Extra_Beds_Report_1.xlsx');
  expect(file['RC Rooms Extra Beds']).toEqual([{ Room: 'Room 19', Building: 'OAG', Floor: 'GF', 'Wood Bed': 2, 'Extra Floor Beds Needed': 2, 'Total Beds': 4, 'Room Gender': expect.any(String), 'Notes / Remarks': 'Near the lift' }]);
  expect(file['Flats Extra Beddings'].map((f) => [f['Flat No'], f['Extra Beddings Requested']])).toEqual([['101', 1], ['102', 3]]);
  expect(file.Summary.at(-1)['Count / Total']).toBe(6);
  await expect(page.getByText('Housekeeping Excel downloaded successfully!')).toBeVisible();

  await page.evaluate(() => (window.print = () => (window.printed = true)));
  await page.getByRole('button', { name: 'Print Checklist' }).click();
  expect(await page.evaluate(() => window.printed)).toBe(true);
});

test('choosing another event and pressing Refresh show the latest bedding figures', async ({ staff, db, world }) => {
  await bedding(db, world);
  const page = await beds(staff);
  await db('UPDATE utsav_room_config SET addl_capacity = 5 WHERE utsavid = 1 AND room_group = ?', ['19']);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => totals(page)).toEqual(['5', '1', '6']);
  await page.getByRole('combobox').first().selectOption({ label: 'Diwali Utsav' });
  await expect.poll(() => totals(page)).toEqual(['2', '1', '3']);
  const file = await sheets(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('Housekeeping_Extra_Beds_Report_3.xlsx');
});

test('an event with nothing configured says so, and a failed load shows why', async ({ staff, stack }) => {
  const page = await staff('housekeepingAdmin', `${BEDS}?utsavid=1`);
  await expect(page.getByText('No RC rooms require extra floor beds.')).toBeVisible();
  const file = await sheets(page, page.getByRole('button', { name: 'Download Excel' }));
  expect([file['RC Rooms Extra Beds'], file['Flats Extra Beddings']]).toEqual([[{ Info: 'No RC rooms requiring extra beds' }], [{ Info: 'No flats requesting extra beddings' }]]);
  await stack.control('POST /network', { mode: 'down', match: '/utsav/' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible();
  await expect(page.locator('#reportContentWrap')).not.toContainText(/Loading|No RC rooms/);
});

test('the bedding list opened from the housekeeping page shows the figures of the event it names', async ({ staff, db, world }) => {
  test.fail(true, 'known: opened from the Extra Bedding Requirement button the list names one event but loads another, so it shows zero');
  await bedding(db, world);
  const page = await staff('housekeepingAdmin', '/admin/maintenance/maintenance.html?department=housekeeping');
  await page.getByText('Extra Bedding Requirement').click();
  await expect(page.locator('#reportContentWrap h3').first()).toBeVisible();
  expect(await totals(page)).toEqual(['2', '1', '3']);
});

test('a resident who later asks for no bedding drops off the list', async ({ staff, db, world }) => {
  test.fail(true, 'known: when a resident changes their bedding request to zero the list keeps the older number');
  await bedding(db, world, [['101', 3, 'need three', 'nitin'], ['101', 0, 'none after all', 'nitin']]);
  const page = await beds(staff);
  expect(await totals(page)).toEqual(['2', '0', '2']);
});

test('the bedding list says whether a room is for men or women', async ({ staff, db, world }) => {
  test.fail(true, 'known: the Room Gender column on the extra bedding list is always empty');
  await bedding(db, world);
  const page = await beds(staff);
  await expect(page.getByRole('row').filter({ hasText: 'Room 19' }).getByRole('cell').nth(6)).toHaveText('F', { timeout: 2000 });
});
