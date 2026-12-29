// WiFi: the pool of temporary codes, its usage report, and permanent code requests.
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const UPLOAD = '/admin/wifi/uploadCodes.html';
const REPORT = '/admin/wifi/wifiReport.html';
const PERMANENT = '/admin/wifi/permanentCodeRequests.html';

function excel(rows, name = 'codes.xlsx') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Sheet1');
  return { name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
}

async function downloaded(page, press) {
  const waiting = page.waitForEvent('download');
  await press();
  const file = await waiting;
  const book = XLSX.readFile(await file.path());
  return { name: file.suggestedFilename(), rows: XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]) };
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const codes = async (db, where = '1') => Object.fromEntries((await db(`SELECT password, status FROM wifi_pwd WHERE ${where}`)).map((c) => [c.password, c.status]));
const pool = async (db) => (await db('SELECT COUNT(*) AS n FROM wifi_pwd'))[0].n;
const requests = (db, card) => db('SELECT status, code, ssid, username, admin_comments, reviewed_by FROM permanent_wifi_codes WHERE cardno = ? ORDER BY id', [card]);
const messages = async (sent) => (await sent()).whatsapp;

test('the menu leads to all three WiFi pages', async ({ staff }) => {
  const page = await staff('wifiAdmin', '/admin/wifi/index.html');
  for (const [link, heading] of [['Upload New Temporary Codes', 'Upload New WiFi Codes'], ['Temporary Wifi Codes Usage Report', 'WiFi Codes Usage Report'], ['Permanent Code Requests', 'Permanent WiFi Code Requests']]) {
    await page.getByRole('link', { name: link }).click();
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await page.goBack();
  }
});

test('staff preview a sheet of new codes and add them, and codes already held are ignored', async ({ staff, db }) => {
  const page = await staff('wifiAdmin', UPLOAD);
  await button(page, 'Preview').click();
  await saw(page, /Please select an Excel file/);
  await button(page, 'Update WiFi DB').click();
  await saw(page, /Select a file first/);

  const sample = await downloaded(page, () => button(page, 'Download Sample Excel').click());
  expect(sample).toEqual({ name: 'sample_temp_wifi_codes.xlsx', rows: [{ password: 'WIFI98231' }, { password: 'WIFI47102' }, { password: 'WIFI58291' }] });

  const file = page.locator('#excelFile');
  await file.setInputFiles(excel([]));
  await button(page, 'Preview').click();
  await expect(page.getByText('No data found.')).toBeVisible();
  await file.setInputFiles(excel([{ password: 'NEW-1' }, { password: '<b>NEW-2</b>' }, { password: 'WIFI-1000' }]));
  await button(page, 'Preview').click();
  await expect(page.getByRole('cell')).toHaveText(['NEW-1', '<b>NEW-2</b>', 'WIFI-1000']);
  expect(await pool(db)).toBe(61);

  await button(page, 'Update WiFi DB').click();
  await saw(page, /2 new record\(s\) inserted\. 1 duplicate\(s\) ignored/);
  expect(await codes(db, "password LIKE '%NEW%'")).toEqual({ 'NEW-1': 'active', '<b>NEW-2</b>': 'active' });
  await button(page, 'Update WiFi DB').click();
  await saw(page, /No new rows to insert/);
  expect(await pool(db)).toBe(63);
});

test('a sheet with the wrong heading or a server that is down adds no codes', async ({ staff, stack, db, allow }) => {
  allow({ server: /uploadcode/ });
  const page = await staff('wifiAdmin', UPLOAD);
  await page.locator('#excelFile').setInputFiles(excel([{ Code: 'NEW-1' }]));
  await button(page, 'Update WiFi DB').click();
  await saw(page, /Upload failed/);
  await stack.control('POST /network', { mode: 'down', match: '/wifi/' });
  page.dialogs.length = 0;
  await button(page, 'Update WiFi DB').click();
  await saw(page, /Upload failed/);
  await button(page, 'Download Active Codes').click();
  await saw(page, /Failed to download active codes/);
  await stack.control('POST /network', { mode: 'up' });
  expect(await pool(db)).toBe(61);
});

test('a code written twice in one sheet is stored once', async ({ staff, db }) => {
  test.fail(true, 'known: a code repeated inside one upload sheet is stored twice, so two members can be given it');
  const page = await staff('wifiAdmin', UPLOAD);
  await page.locator('#excelFile').setInputFiles(excel([{ password: 'TWICE-1' }, { password: 'TWICE-1' }]));
  await button(page, 'Update WiFi DB').click();
  await saw(page, /inserted/);
  expect((await db("SELECT COUNT(*) AS n FROM wifi_pwd WHERE password = 'TWICE-1'"))[0].n).toBe(1);
});

test('staff deactivate, bring back and delete codes from a sheet, after a dry run, never touching used ones', async ({ staff, db }) => {
  const page = await staff('wifiAdmin', UPLOAD);
  const run = button(page, 'Execute Action');
  const result = page.locator('#bulkActionResult');
  const file = page.locator('#bulkActionFile');
  const state = () => codes(db, "password IN ('WIFI-1000', 'WIFI-1001', 'WIFI-USED')");
  const fresh = { 'WIFI-1000': 'active', 'WIFI-1001': 'active', 'WIFI-USED': 'inactive' };
  const sheet = excel([{ password: 'WIFI-1000' }, { password: 'WIFI-1001' }, { password: 'WIFI-USED' }, { password: 'NOPE' }]);

  await run.click();
  await saw(page, /Please select an Excel file first/);
  await file.setInputFiles(excel([{ wrong: 'x' }]));
  await run.click();
  await saw(page, /No passwords found/);

  await file.setInputFiles(sheet);
  await page.getByLabel('Dry Run').check();
  await run.click();
  await expect(result).toContainText('2 code(s) would be deactivated');
  await expect(result).toContainText('Total submitted in file: 4');
  await expect(result).toContainText('Used codes skipped: WIFI-USED');
  await expect(result).toContainText('Not found in DB: 1');
  expect(await state()).toEqual(fresh);

  await page.getByLabel('Dry Run').uncheck();
  page.answer = false;
  await run.click();
  await saw(page, /sure you want to deactivate 4 code/);
  expect(await state()).toEqual(fresh);
  await run.click();
  await expect(result).toContainText('Successfully deactivated 2 code(s).');
  expect(await state()).toEqual({ 'WIFI-1000': 'deactivated', 'WIFI-1001': 'deactivated', 'WIFI-USED': 'inactive' });

  for (const [action, said, status] of [['Reactivate Codes', 'reactivated 2', 'active'], ['Delete Codes (Soft Delete)', 'deleted 2', 'deleted'], ['Reactivate Codes', 'reactivated 0', 'deleted']]) {
    await page.locator('#bulkActionSelect').selectOption({ label: action });
    await file.setInputFiles(sheet);
    await run.click();
    await expect(result).toContainText(`Successfully ${said} code(s).`);
    expect(await state()).toEqual({ 'WIFI-1000': status, 'WIFI-1001': status, 'WIFI-USED': 'inactive' });
  }
});

test('the active code download lists unused codes only, and a deactivated code is never handed out', async ({ staff, api, db, world }) => {
  const page = await staff('wifiAdmin', UPLOAD);
  const file = await downloaded(page, () => button(page, 'Download Active Codes').click());
  expect(file.name).toMatch(/^current_active_wifi_codes_\d{4}-\d\d-\d\d\.xlsx$/);
  expect(file.rows).toHaveLength(60);
  expect(file.rows).not.toContainEqual({ password: 'WIFI-USED' });

  await page.locator('#bulkActionFile').setInputFiles(excel(file.rows.filter((r) => r.password !== 'WIFI-1059')));
  await button(page, 'Execute Action').click();
  await expect(page.locator('#bulkActionResult')).toContainText('deactivated 59');
  await db("UPDATE wifi_pwd SET cardno = NULL, roombookingid = NULL, status = 'deleted' WHERE password = 'WIFI-USED'");
  const given = await api('POST', '/admin/stay/kiosk/wifi/generate_temp_code', { cardno: world.people.vikram.cardno }, 'roomAdmin');
  expect(given.body.data).toBe('WIFI-1059');
  await button(page, 'Download Active Codes').click();
  await saw(page, /No active codes found/);
});

const listed = (page) => page.locator('#gateRecords tr').filter({ visible: true });
const code = (page, password) => page.locator('#gateRecords tr').filter({ has: page.getByText(password, { exact: true }) });
const count = (page) => page.locator('#activeCount');

async function report(staff) {
  const page = await staff('wifiAdmin', REPORT);
  await expect(count(page)).toContainText('Active Codes: 60');
  return page;
}

test('the usage report shows who was given a code and narrows by booking type, dates and search', async ({ staff, world }) => {
  const page = await report(staff);
  await expect(count(page)).toHaveText('Active Codes: 60 | Used Codes: 1 | Deactivated Codes: 0 | Deleted Codes: 0');
  await expect(listed(page)).toHaveCount(60);
  const status = page.locator('#statusFilter');
  await status.selectOption('Used');
  await expect(listed(page)).toHaveCount(1);
  await expect(code(page, 'WIFI-USED')).toContainText(world.people.vikram.name);
  await expect(code(page, 'WIFI-USED')).toContainText(world.people.vikram.phone);

  await page.locator('#bookingTypeFilter').selectOption('Flat');
  await expect(page.getByText('No data available')).toBeVisible();
  await page.locator('#bookingTypeFilter').selectOption('Room');
  await expect(code(page, 'WIFI-USED')).toBeVisible();

  await page.locator('#startDate').fill('2099-01-01');
  await page.locator('#applyDateFilter').click();
  await expect(page.getByText('No data available')).toBeVisible();
  await page.locator('#clearDateFilter').click();
  await page.locator('#startDate').fill(world.today);
  await page.locator('#endDate').fill(world.today);
  await page.locator('#applyDateFilter').click();
  await expect(code(page, 'WIFI-USED')).toBeVisible();
  const file = await downloaded(page, () => page.locator('#downloadBtnContainer').getByRole('button').click());
  const stamp = world.today.split('-').reverse().join('');
  expect(file.name).toBe(`wifi_inactive_${stamp}_${stamp}.xlsx`);
  expect(file.rows).toEqual([expect.objectContaining({ password: 'WIFI-USED', issuedto: world.people.vikram.name, cardno: world.people.vikram.cardno })]);

  await page.locator('#bookingTypeFilter').selectOption('All');
  await status.selectOption('All');
  await expect(listed(page)).toHaveCount(61);
  await page.getByPlaceholder('Search...').fill('WIFI-105');
  await expect(listed(page)).toHaveCount(10);
});

test('staff tick codes on the report to deactivate, bring back and delete them', async ({ staff, db }) => {
  const page = await report(staff);
  const status = page.locator('#statusFilter');
  await button(page, 'Deactivate Selected').click();
  await saw(page, /select at least one code/);
  await page.getByPlaceholder('Search...').fill('WIFI-100');
  await expect(listed(page)).toHaveCount(10);
  await page.locator('#selectAllCheckbox').check();
  await expect(page.locator('#selectedCountText')).toHaveText('10 selected');
  await page.locator('#selectAllCheckbox').uncheck();
  await code(page, 'WIFI-1000').getByRole('checkbox').check();
  await code(page, 'WIFI-1001').getByRole('checkbox').check();
  await expect(page.locator('#selectedCountText')).toHaveText('2 selected');
  page.answer = false;
  await button(page, 'Deactivate Selected').click();
  await saw(page, /deactivate 2 selected/);
  expect(await codes(db, "status = 'deactivated'")).toEqual({});
  await button(page, 'Deactivate Selected').click();
  await saw(page, /Successfully deactivated 2 code/);
  await expect(count(page)).toContainText('Deactivated Codes: 2');

  await page.getByPlaceholder('Search...').fill('');
  await status.selectOption('Deactivated');
  await expect(listed(page)).toHaveCount(2);
  await code(page, 'WIFI-1000').getByRole('checkbox').check();
  await button(page, 'Reactivate Selected').click();
  await saw(page, /Successfully reactivated 1 code/);
  await expect(listed(page)).toHaveCount(1);
  await code(page, 'WIFI-1001').getByRole('checkbox').check();
  await button(page, 'Delete Selected (Soft)').click();
  await saw(page, /Successfully deleted 1 code/);
  await status.selectOption('Deleted');
  await expect(listed(page)).toHaveCount(1);
  await expect(button(page, 'Delete Selected (Soft)')).toBeHidden();
  await status.selectOption('All');
  await expect(code(page, 'WIFI-1001')).toHaveCount(0);
  expect(await codes(db, "password IN ('WIFI-1000', 'WIFI-1001')")).toEqual({ 'WIFI-1000': 'active', 'WIFI-1001': 'deleted' });

  await status.selectOption('Unused');
  await code(page, 'WIFI-1002').getByRole('checkbox').check();
  await db("UPDATE wifi_pwd SET cardno = '1000000113', status = 'inactive' WHERE password = 'WIFI-1002'");
  await button(page, 'Delete Selected (Soft)').click();
  await saw(page, /Successfully deleted 0 code/);
  expect(await codes(db, "password = 'WIFI-1002'")).toEqual({ 'WIFI-1002': 'inactive' });
});

test('the report says when it cannot load or save', async ({ staff, stack, db }) => {
  const page = await report(staff);
  await stack.control('POST /network', { mode: 'down', match: '/wifi/' });
  await code(page, 'WIFI-1000').getByRole('checkbox').check();
  await button(page, 'Deactivate Selected').click();
  await saw(page, /Error: /);
  page.dialogs.length = 0;
  await page.reload();
  await saw(page, /Failed to fetch wifi records/);
  await stack.control('POST /network', { mode: 'up' });
  expect(await codes(db, "password = 'WIFI-1000'")).toEqual({ 'WIFI-1000': 'active' });
});

for (const [name, address, path] of [['usage report', REPORT, '/wifirecords'], ['request list', PERMANENT, '/api/v1/admin/wifi/permanent']]) {
  test(`the ${name} says the sign-in has expired instead of looking empty`, async ({ staff, stack }) => {
    test.fail(true, 'known: with an expired sign-in the WiFi report and request list look empty, with no message');
    const page = await staff('wifiAdmin', null, { token: 'expired' });
    const answered = page.waitForResponse((r) => r.url().includes(path));
    await page.goto(stack.panel + address);
    expect((await answered).status()).toBe(401);
    await expect.poll(() => page.dialogs.length, { timeout: 2000 }).toBeGreaterThan(0);
  });
}

const rows = (page) => page.locator('#wifiRequestTable tbody tr');
const request = (page, name) => rows(page).filter({ hasText: name });

async function permanent(staff) {
  const page = await staff('wifiAdmin', PERMANENT);
  await expect(rows(page)).toHaveCount(2);
  return page;
}

async function act(page, name, { status, ssid, code: value, comments }) {
  await request(page, name).getByRole('button', { name: 'Take Action' }).click();
  if (status) await page.getByLabel('New Status:').selectOption(status);
  if (ssid) await page.getByLabel('SSID:').selectOption(ssid);
  if (value !== undefined) await page.getByLabel('Permanent Code (if approving):').fill(value);
  if (comments) await page.getByLabel('Admin Comments:').fill(comments);
  page.dialogs.length = 0;
  await page.locator('#actionModal').getByRole('button', { name: 'Submit' }).click();
}

test('staff approve a new request with a code, and the member is told', async ({ staff, db, sent, world }) => {
  const { rohan, mira } = world.people;
  const page = await permanent(staff);
  await page.locator('#statusFilter').selectOption('Pending – New');
  await expect(rows(page)).toHaveCount(1);
  await expect(request(page, rohan.name)).toContainText(rohan.cardno);
  await request(page, rohan.name).getByRole('button', { name: 'Take Action' }).click();
  await expect(page.getByLabel('User Name:')).toHaveValue('Rohan laptop');
  await page.locator('#actionModal').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('User Name:')).toBeHidden();

  await act(page, rohan.name, { code: '' });
  await saw(page, /Permanent code is required for approval/);
  expect((await requests(db, rohan.cardno))[0].status).toBe('pending');
  await page.locator('#actionModal').getByText('×').click();

  await act(page, rohan.name, { ssid: 'SRATRC', code: 'RH-777', comments: 'Welcome' });
  await saw(page, /approved successfully/);
  await expect(rows(page)).toHaveCount(0);
  expect(await requests(db, rohan.cardno)).toEqual([{ status: 'approved', code: 'RH-777', ssid: 'SRATRC', username: 'Rohan laptop', admin_comments: 'Welcome', reviewed_by: 'wifiAdmin' }]);
  await expect.poll(async () => (await messages(sent)).map((m) => [m.to.slice(-10), m.template])).toEqual([[rohan.phone, expect.stringMatching(/^per_wf_code_req_/)]]);

  await page.locator('#statusFilter').selectOption('Approved');
  await expect(rows(page)).toHaveCount(2);
  await page.getByPlaceholder('Search...').fill(mira.name);
  await expect(rows(page).filter({ visible: true })).toHaveCount(1);
  await expect(request(page, mira.name)).toContainText('PERM-1');
});

test('staff handle a reset request, reject one and delete one', async ({ staff, db, world }) => {
  const { rohan, mira } = world.people;
  const page = await permanent(staff);
  await db("UPDATE permanent_wifi_codes SET status = 'reset' WHERE cardno = ?", [mira.cardno]);
  await page.locator('#statusFilter').selectOption('Pending – Reset');
  await expect(rows(page)).toHaveCount(1);
  await request(page, mira.name).getByRole('button', { name: 'Take Action' }).click();
  await expect(page.getByLabel('Permanent Code (if approving):')).toHaveValue('PERM-1');
  await page.locator('#actionModal').getByRole('button', { name: 'Cancel' }).click();
  await act(page, mira.name, { code: 'PERM-2' });
  await saw(page, /approved successfully/);
  expect((await requests(db, mira.cardno))[0]).toMatchObject({ status: 'approved', code: 'PERM-2' });

  await page.locator('#statusFilter').selectOption('All');
  await act(page, rohan.name, { status: 'Rejected', comments: 'Not eligible' });
  await saw(page, /rejected successfully/);
  await page.locator('#statusFilter').selectOption('Rejected');
  await expect(rows(page)).toHaveCount(1);
  await act(page, rohan.name, { status: 'Deleted' });
  await saw(page, /deleted successfully/);
  await page.locator('#statusFilter').selectOption('Deleted');
  await act(page, rohan.name, { status: 'Deleted' });
  await saw(page, /already deleted/);
  expect((await requests(db, rohan.cardno))[0].status).toBe('deleted');
});

test('the request list downloads to Excel, and failures are reported', async ({ staff, stack, db, world }) => {
  const page = await permanent(staff);
  const file = await downloaded(page, () => button(page, 'Download Excel').click());
  expect(file.name).toBe('permanent_wifi_requests_all.xlsx');
  expect(file.rows.map((r) => [r.issuedto, r.status, r.code || '']).sort()).toEqual([[world.people.mira.name, 'approved', 'PERM-1'], [world.people.rohan.name, 'pending', '']]);

  await stack.control('POST /network', { mode: 'down', match: '/wifi/permanent' });
  await act(page, world.people.rohan.name, { code: 'X' });
  await saw(page, /❌/);
  await page.reload();
  await saw(page, /Error fetching requests/);
  await stack.control('POST /network', { mode: 'up' });
  expect((await requests(db, world.people.rohan.cardno))[0].status).toBe('pending');
});

async function lookUp(page, phone, device) {
  await button(page, 'Add Code Manually').click();
  const modal = page.locator('#manualAddModal');
  await page.locator('#manualMobno').fill(phone);
  await page.locator('#manualMobno').press('Tab');
  await expect(page.locator('#manualCardno')).not.toHaveValue('');
  if (device) await page.locator('#manualDeviceType').selectOption(device);
  return modal;
}

test('staff add a code by hand for a member found by mobile number', async ({ staff, db, sent, world }) => {
  const { vikram } = world.people;
  const page = await permanent(staff);
  await button(page, 'Add Code Manually').click();
  await page.locator('#manualMobno').fill('9000000000');
  await page.locator('#manualMobno').press('Tab');
  await saw(page, /not found/i);
  await expect(page.locator('#manualMobno')).toHaveValue('');
  await page.locator('#manualAddModal').getByRole('button', { name: 'Cancel' }).click();

  const modal = await lookUp(page, vikram.phone, 'Laptop');
  await expect(page.locator('#manualIssuedto')).toHaveValue(vikram.name);
  await expect(page.locator('#manualUsername')).toHaveValue('vikramsavla0113pc');
  await modal.getByRole('button', { name: 'Submit' }).click();
  await saw(page, /Please fill all required fields/);
  await page.locator('#manualSsid').selectOption('BACKOFFICE');
  await page.locator('#manualCode').fill('VS-1');
  await modal.getByRole('button', { name: 'Submit' }).click();
  await saw(page, /added successfully/);
  await expect(rows(page)).toHaveCount(3);
  await expect(modal).toBeHidden();
  expect(await requests(db, vikram.cardno)).toEqual([expect.objectContaining({ status: 'approved', code: 'VS-1', ssid: 'BACKOFFICE', username: 'vikramsavla0113pc' })]);
  await expect.poll(async () => (await messages(sent)).map((m) => m.to.slice(-10))).toEqual([vikram.phone]);
});

test('pressing Submit twice on a hand-added code adds it once', async ({ staff, db, world }) => {
  test.fail(true, 'known: pressing Submit twice on Add Code Manually adds the same code twice');
  const page = await permanent(staff);
  const modal = await lookUp(page, world.people.vikram.phone, 'Mobile');
  await page.locator('#manualSsid').selectOption('SRATRC');
  await page.locator('#manualCode').fill('VS-2');
  await modal.getByRole('button', { name: 'Submit' }).dblclick();
  await saw(page, /added successfully/);
  await page.waitForLoadState('networkidle');
  expect(await requests(db, world.people.vikram.cardno)).toHaveLength(1);
});

test('the router export has one account per approved code, grouped by the kind of member', async ({ staff, stack, world }) => {
  const { rohan, vikram } = world.people;
  const page = await permanent(staff);
  await act(page, rohan.name, { ssid: 'SRATRC', code: 'RH-1' });
  await saw(page, /approved successfully/);
  const modal = await lookUp(page, vikram.phone, 'Laptop');
  await page.locator('#manualSsid').selectOption('SRATRC');
  await page.locator('#manualCode').fill('VS-1');
  await modal.getByRole('button', { name: 'Submit' }).click();
  await saw(page, /added successfully/);
  await expect(rows(page)).toHaveCount(3);

  const open = () => button(page, 'For Router Portal').click();
  const run = () => button(page, 'Export').click();
  const type = page.getByLabel('Filter Type:');
  await open();
  await expect(page.getByLabel('Hours:')).toHaveValue('2');
  const recent = await downloaded(page, run);
  expect(recent.name).toMatch(/^wifi_portal_accounts_hours_\d{4}-\d\d-\d\d\.xlsx$/);
  expect(recent.rows.map((r) => r.Password).sort()).toEqual(['RH-1', 'VS-1']);
  expect(recent.rows.find((r) => r.Password === 'VS-1')).toMatchObject({
    Account: 'vikramsavla0113pc', First_name: 'Vikram_Savla', Last_name: 'Laptop', Alias: 'Vikram_Savla_Laptop', User_group: 'NonPRpermanentCode'
  });
  expect(recent.rows.find((r) => r.Password === 'RH-1').User_group).toBe('Residents');

  await open();
  await type.selectOption('All Approved Codes');
  const all = await downloaded(page, run);
  expect(all.rows).toHaveLength(3);
  expect(all.rows.find((r) => r.Password === 'PERM-1')).toMatchObject({ User_group: '1Yr1DeviceUnlimitedData' });
  expect(all.rows.find((r) => r.Password === 'PERM-1').Account).toBe('Mira phone');

  await open();
  await page.getByLabel('Hours:').fill('0');
  await run();
  await saw(page, /valid number of hours/);
  await type.selectOption('Date Range');
  await run();
  await saw(page, /both start and end dates/);
  await page.getByLabel('Start Date:').fill(world.today);
  await page.getByLabel('End Date:').fill(world.today);
  const dated = await downloaded(page, run);
  expect(dated.rows.map((r) => r.Password).sort()).toEqual(['RH-1', 'VS-1']);
  await open();
  await page.getByLabel('Hours:').fill('2');
  await stack.control('POST /network', { mode: 'down', match: '/portal-export' });
  await run();
  await saw(page, /Export failed/);
  await page.locator('#routerExportModal').getByRole('button', { name: 'Cancel' }).click();
  await expect(type).toBeHidden();
});

const result = (page) => page.locator('#uploadResultModal');
const sheetIn = async (page, which, sheetRows) => {
  if (await result(page).isVisible()) await result(page).getByRole('button', { name: 'Close' }).click();
  await page.locator(`#${which}ExcelInput`).setInputFiles(excel(sheetRows));
};

test('staff insert codes from a sheet: preview, confirm, then refuse the same rows again', async ({ staff, db, sent, world }) => {
  const { vikram } = world.people;
  const page = await permanent(staff);
  const good = [{ id: 500, cardno: vikram.cardno, code: 'NEW-1', ssid: 'SRATRC', devicetype: 'mobile' }];
  await page.getByLabel('Dry Run').check();
  await sheetIn(page, 'insert', good);
  await expect(result(page).getByRole('heading')).toHaveText('Dry Run: Plan for Insert');
  await expect(result(page)).toContainText('vikramsavla0113ph');
  await expect(result(page)).toContainText('NEW-1');
  expect(await requests(db, vikram.cardno)).toEqual([]);
  await result(page).getByRole('button', { name: 'Close' }).click();

  await page.getByLabel('Dry Run').uncheck();
  page.answer = false;
  await sheetIn(page, 'insert', good);
  await saw(page, /INSERT new records/);
  expect(await requests(db, vikram.cardno)).toEqual([]);
  await sheetIn(page, 'insert', good);
  await expect(result(page)).toContainText('Inserted records: 1');
  expect(await requests(db, vikram.cardno)).toEqual([expect.objectContaining({ status: 'approved', code: 'NEW-1', username: 'vikramsavla0113ph', reviewed_by: 'wifiAdmin' })]);
  await expect.poll(async () => (await messages(sent)).map((m) => m.to.slice(-10))).toEqual([vikram.phone]);

  await expect(rows(page)).toHaveCount(3);
  await page.getByLabel('Dry Run').uncheck();
  await sheetIn(page, 'insert', good);
  await expect(result(page)).toContainText('No new rows to insert');
  await sheetIn(page, 'insert', [{ id: 501, cardno: '999', code: 'A' }, { id: 502, cardno: vikram.cardno, status: 'rejected' }, { id: 'x', cardno: vikram.cardno }]);
  await expect(result(page)).toContainText("Invalid status: 'rejected'");
  await expect(result(page)).toContainText("Invalid or missing ID: 'x'");
  expect(await requests(db, vikram.cardno)).toHaveLength(1);
});

test('staff update requests from a sheet, and one bad row stops the whole sheet', async ({ staff, db, sent, world }) => {
  const { rohan, vikram } = world.people;
  const page = await permanent(staff);
  const [{ id }] = await db('SELECT id FROM permanent_wifi_codes WHERE cardno = ?', [rohan.cardno]);
  const good = { id, cardno: rohan.cardno, code: 'RH-9', ssid: 'SRATRC', status: 'approved' };

  await sheetIn(page, 'update', []);
  await saw(page, /UPDATE existing records/);
  await expect(result(page)).toContainText('Excel file is empty');
  await sheetIn(page, 'update', [good, { id, cardno: vikram.cardno, code: 'B', status: 'approved' }]);
  await expect(result(page)).toContainText(`No record found matching ID '${id}'`);
  await expect(result(page)).toContainText('Row 3');
  expect((await requests(db, rohan.cardno))[0].status).toBe('pending');

  await result(page).getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Dry Run').check();
  await sheetIn(page, 'update', [good]);
  await expect(result(page).getByRole('heading')).toHaveText('Dry Run: Plan for Update');
  await expect(result(page)).toContainText('Planned updates: 1');
  await expect(result(page).getByRole('row').filter({ hasText: 'code' })).toContainText('RH-9');
  expect((await requests(db, rohan.cardno))[0].status).toBe('pending');

  await result(page).getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Dry Run').uncheck();
  page.answer = false;
  await sheetIn(page, 'update', [good]);
  expect((await requests(db, rohan.cardno))[0].status).toBe('pending');
  await sheetIn(page, 'update', [good]);
  await expect(result(page)).toContainText('Updated records: 1');
  expect((await requests(db, rohan.cardno))[0]).toMatchObject({ status: 'approved', code: 'RH-9', ssid: 'SRATRC' });
  await expect.poll(async () => (await messages(sent)).map((m) => m.to.slice(-10))).toEqual([rohan.phone]);
});

test('a sheet upload that fails on the way says so', async ({ staff, stack, db, world }) => {
  const page = await permanent(staff);
  await stack.control('POST /network', { mode: 'down', match: 'percode' });
  const sheet = [{ id: 500, cardno: world.people.vikram.cardno, code: 'N' }];
  await sheetIn(page, 'insert', sheet);
  await saw(page, /Insert failed due to an error/);
  await sheetIn(page, 'update', sheet);
  await saw(page, /Update failed due to an error/);
  expect(await requests(db, world.people.vikram.cardno)).toEqual([]);
});

test('the insert preview says how many rows it would add', async ({ staff, world }) => {
  test.fail(true, 'known: the insert dry run says "Planned inserts: undefined" instead of the number of rows');
  const page = await permanent(staff);
  await page.getByLabel('Dry Run').check();
  await sheetIn(page, 'insert', [{ id: 500, cardno: world.people.vikram.cardno, code: 'N-1' }]);
  await expect(result(page)).toContainText('Planned inserts: 1', { timeout: 2000 });
});

test('Dry Run is ticked when the request page opens', async ({ staff }) => {
  test.fail(true, 'known: Dry Run is not ticked by default, so choosing a sheet goes straight to a real change');
  const page = await permanent(staff);
  await expect(page.getByLabel('Dry Run')).toBeChecked({ timeout: 2000 });
});

test('only WiFi staff can open the pages or change codes', async ({ staff, api, db, world }) => {
  const page = await staff('roomAdmin', PERMANENT);
  await expect(page).not.toHaveURL(/wifi/);
  const attempts = [
    ['GET', '/admin/wifi/wifirecords'], ['GET', '/admin/wifi/permanent'], ['GET', '/admin/wifi/permanent/portal-export'],
    ['POST', '/admin/wifi/temp/bulk-action', { action: 'delete', passwords: ['WIFI-1000'] }],
    ['PUT', '/admin/wifi/permanent/1', { action: 'deleted' }],
    ['POST', '/admin/wifi/manual', { mobno: world.people.vikram.phone, cardno: world.people.vikram.cardno, ssid: 'SRATRC', code: 'X' }]
  ];
  for (const [method, path, body] of attempts) {
    expect((await api(method, path, body, 'roomAdmin')).status).toBe(401);
    expect((await api(method, path, body)).status).toBe(401);
  }
  expect((await api('POST', '/admin/wifi/temp/bulk-action', { action: 'burn', passwords: ['WIFI-1000'] }, 'wifiAdmin')).status).toBe(400);
  expect((await api('PUT', '/admin/wifi/permanent/999999', { action: 'approved', permanent_code: 'X' }, 'wifiAdmin')).status).toBe(404);
  expect(await pool(db)).toBe(61);
  expect(await codes(db, "password = 'WIFI-1000'")).toEqual({ 'WIFI-1000': 'active' });
  expect(await requests(db, world.people.vikram.cardno)).toEqual([]);
});
