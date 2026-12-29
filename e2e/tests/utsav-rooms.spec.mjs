// System Room Allocation: preparing the rooms, running and applying the allocation, and the bed lists used during the Utsav.
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';
import { download, row } from './utsav.helpers.mjs';

const open = (utsav = 1) => `/admin/utsav/systemRoomAllocation.html?utsavId=${utsav}`;
const tab = (page, name) => page.getByRole('button', { name }).click();
const toast = (page) => page.locator('#toastMsg');

const join = (db, p, { utsav = 1, pack = utsav === 1 ? 1 : 4, status = 'confirmed', room = null, id = `room-${utsav}-${p.cardno}` } = {}) =>
  db(
    "INSERT INTO utsav_booking (bookingid, cardno, utsavid, packageid, arrival, volunteer, status, roomno, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'self', 'none', ?, ?, 'USER', NOW(), NOW())",
    [id, p.cardno, utsav, pack, status, room]
  );
const give = (db, p, room, utsav = 1) => db('UPDATE utsav_booking SET roomno = ? WHERE utsavid = ? AND cardno = ?', [room, utsav, p.cardno]);
const roomOf = async (db, p, utsav = 1) => (await db('SELECT roomno FROM utsav_booking WHERE utsavid = ? AND cardno = ?', [utsav, p.cardno]))[0].roomno;
const config = async (db, room, utsav = 1) => (await db('SELECT * FROM utsav_room_config WHERE utsavid = ? AND room_group = ?', [utsav, room]))[0];
const prepare = (api, utsav = 1) => api('POST', '/admin/utsav/init-room-inventory', { utsavid: utsav }, 'utsavAdmin');

/** Hetal and Leela are already going; add two more men, a flat owner and a card with no profile. */
async function guests(db, world) {
  const { dev, kishor, nitin, nisha } = world.people;
  for (const p of [dev, kishor, nitin, nisha]) await join(db, p);
}

const inventoryRow = (page, room) =>
  page.locator('#inventoryTableWrap tbody tr').filter({ has: page.locator('strong', { hasText: new RegExp(`^${room}$`) }) });

function sheet(rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Sheet1');
  return { name: 'rooms.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
}

test('staff reach the page from the bookings list and prepare the rooms for the Utsav', async ({ staff, world, db }) => {
  await guests(db, world);
  const page = await staff('utsavAdmin', '/admin/utsav/utsavBookingslist.html?utsavId=1&status=confirmed');
  await page.getByRole('button', { name: 'System Room Allocation' }).click();
  await expect(page.locator('#utsavBadge')).toHaveText(world.events.utsav.name);

  await tab(page, /Reload Inventory/);
  await expect(page.locator('#inventoryTableWrap')).toContainText('No rooms configured for this event yet');
  page.answer = false;
  await tab(page, /Initialize/);
  expect(await db('SELECT id FROM utsav_room_config')).toHaveLength(0);
  await tab(page, /Initialize/);
  await expect(toast(page)).toContainText('7M / 7F');
  await expect(page.locator('#inventoryTableWrap')).toContainText('15 rooms total: 15 RC + 0 external');
  expect(await config(db, '23')).toMatchObject({ is_blocked: 1, avail_capacity: 0 });

  const room = inventoryRow(page, 19);
  await room.locator('input[type="number"]').fill('1');
  await room.locator('select').selectOption('F');
  await room.getByPlaceholder('Notes...').fill('mattress by the door');
  await expect(room.locator('[id^="total_"]')).toHaveText('3');
  await room.getByRole('button', { name: 'Save' }).click();
  await expect(toast(page)).toHaveText(/Room 19 updated/);
  expect(await config(db, '19')).toMatchObject({ addl_capacity: 1, avail_capacity: 3, gender_override: 'F', notes: 'mattress by the door' });

  await inventoryRow(page, 20).getByRole('checkbox').check();
  await inventoryRow(page, 22).getByPlaceholder('Notes...').fill('near the hall');
  await page.locator('#inventoryTableWrap th', { hasText: 'Total Bed' }).click();
  await expect(inventoryRow(page, 20).getByRole('checkbox')).toBeChecked();
  await tab(page, /Save All Room Changes/);
  await expect(toast(page)).toHaveText(/Saved all 15 room configurations/);
  expect(await config(db, '20')).toMatchObject({ is_blocked: 1, avail_capacity: 0 });
  expect(await config(db, '22')).toMatchObject({ notes: 'near the hall' });

  const rooms = page.locator('#inventoryTableWrap tbody strong');
  await page.locator('#inventoryTableWrap th', { hasText: /^Room\s*$/ }).click();
  await expect(rooms.first()).toHaveText('1');
  await page.locator('#inventoryTableWrap th', { hasText: /^Room\s*$/ }).click();
  await expect(rooms.first()).toHaveText('52');
});

test('staff add hotel rooms by hand and from the template', async ({ staff, db }) => {
  const page = await staff('utsavAdmin', open());
  const template = await download(page, page.getByRole('button', { name: 'Download Template' }));
  expect(template.name).toBe('External_Rooms_Template.xlsx');
  expect(template.first[0]).toMatchObject({ room_group: 'Hotel_101', base_capacity: 2 });

  await page.getByRole('button', { name: 'Add Manually' }).click();
  await page.getByRole('button', { name: 'Add Manually' }).click();
  const lines = page.locator('#externalRoomsWrap tbody tr');
  await lines.nth(1).locator('button').click();
  await expect(lines).toHaveCount(1);
  await lines.getByPlaceholder('101').fill('H1');
  await lines.getByPlaceholder('Hotel Name').fill('Sea View');
  await lines.locator('input[type="number"]').nth(1).fill('3');
  await lines.locator('select').selectOption('M');
  await page.getByRole('button', { name: 'Save External Rooms' }).click();
  await expect(toast(page)).toHaveText(/1 added, 0 updated/);
  expect(await config(db, 'H1')).toMatchObject({ property: 'Sea View', is_inside_rc: 0, base_capacity: 3, avail_capacity: 3, gender_override: 'M' });

  await page.locator('#extExcelInput').setInputFiles(sheet([{ room_group: 'H1', property: 'Sea View', base_capacity: 4 }, { room_group: 'H2', property: 'Sea View', base_capacity: 2, addl_capacity: 1 }]));
  await expect(lines).toHaveCount(2);
  await page.getByRole('button', { name: 'Save External Rooms' }).click();
  await expect(toast(page)).toHaveText(/1 added, 1 updated/);
  expect(await config(db, 'H2')).toMatchObject({ avail_capacity: 3 });
  await expect(page.locator('#inventoryTableWrap')).toContainText('2 rooms total: 0 RC + 2 external');
});

test('staff try the allocation, look through it, download it and apply it', async ({ staff, api, world, db }) => {
  await guests(db, world);
  await prepare(api);
  const { nitin, nisha, leela, dev } = world.people;
  const page = await staff('utsavAdmin', open());
  await tab(page, /Run Allocation/);
  await tab(page, /Run Smart Allocation/);
  await expect(page.locator('#kpiTotal')).toHaveText('6');
  await expect(page.locator('#kpiAllocated')).toHaveText('5');
  await expect(page.locator('#kpiReview')).toHaveText('1');
  await expect(page.locator('#genderSplitText')).toContainText('Based on 3 male and 3 female registrations');
  const people = page.locator('#runTableWrap tbody tr');
  await expect(row(page.locator('#runTableWrap'), nitin.name).locator('.room-inp')).toHaveValue('Flat 101');
  await expect(row(page.locator('#runTableWrap'), nisha.name)).toContainText('Missing data: Age, Center');

  const filter = async (id, value, count) => {
    await page.locator(id).selectOption(value);
    await expect(people).toHaveCount(count);
    await page.locator(id).selectOption('all');
  };
  await filter('#runStatusFilter', 'allocated', 5);
  await filter('#runStatusFilter', 'review', 1);
  await filter('#runStayFilter', 'flat', 1);
  await filter('#runStayFilter', 'rc', 4);
  await filter('#runGenderFilter', 'F', 3);
  await filter('#runPriorityFilter', 'senior', 2);
  await filter('#runPriorityFilter', 'flat', 1);
  await filter('#runPackageFilter', 'Whole Utsav', 6);
  await page.locator('#runSearch').fill(dev.cardno);
  await expect(people).toHaveCount(1);
  await page.locator('#runSearch').fill('nobody at all');
  await expect(page.locator('#runTableWrap')).toContainText('No guests match filters');
  await page.locator('#runSearch').fill('');
  await page.locator('#runTableWrap th', { hasText: 'Participant' }).click();
  await expect(people.first()).toContainText(dev.name);

  const file = await download(page, page.getByRole('button', { name: 'Download Dry Run Excel' }));
  expect(file.name).toBe('Guru_Purnima_Utsav_Room_Allocation_Dry_Run.xlsx');
  const sheetRow = (p) => file.sheets['Allocations Dry Run'].find((r) => String(r['Card No']) === p.cardno);
  expect(sheetRow(nitin)).toMatchObject({ 'Suggested Room / Bed': 'Flat 101', 'Stay Location': 'Flat', Status: 'Allocated' });
  expect(sheetRow(nisha).Status).toBe('Review Required');
  expect(sheetRow(leela)['Senior (65+)']).toBe('YES');
  expect(file.sheets['Room Inventory Status'].length).toBe(14);

  await tab(page, /Review Flags/);
  await expect(row(page.locator('#reviewTableWrap'), nisha.name)).toContainText('Age, Center');
  await tab(page, /Run Allocation/);

  await page.getByRole('button', { name: /Clear/ }).first().click();
  await expect(page.locator('#applyAllocBtn')).toBeDisabled();
  await page.locator('#runSelectAll').check();
  await expect(page.locator('#runSelCount')).toHaveText('6 selected');
  await page.locator('#runSelectAll').uncheck();
  await page.getByRole('button', { name: 'Select All Suggested' }).click();
  await row(page.locator('#runTableWrap'), leela.name).getByRole('checkbox').uncheck();
  await row(page.locator('#runTableWrap'), leela.name).getByRole('checkbox').check();
  const devRoom = await row(page.locator('#runTableWrap'), dev.name).locator('.room-inp').inputValue();
  await page.locator('#applyAllocBtn').click();
  await expect(toast(page)).toHaveText(/updated room allocations for 5 booking/);
  expect(await roomOf(db, dev)).toBe(devRoom);
  expect(await roomOf(db, nitin)).toBe('Flat 101');
  expect(await roomOf(db, nisha)).toBeNull();
  await expect(row(page.locator('#runTableWrap'), dev.name)).toContainText(devRoom);
});

test('the run explains itself when there are no rooms yet or the server cannot be reached', async ({ staff, stack, allow }) => {
  allow({ server: /run-smart-allocation|room-inventory/ });
  const page = await staff('utsavAdmin', open());
  await tab(page, /Run Allocation/);
  await tab(page, /Run Smart Allocation/);
  await expect(toast(page)).toContainText('initialize rooms first');
  await expect(page.locator('#runAllocBtn')).toBeEnabled();
  await stack.control('POST /network', { mode: 'down', match: '/room-inventory' });
  await tab(page, /Room Inventory/);
  await tab(page, /Reload Inventory/);
  await expect(page.locator('#inventoryTableWrap')).not.toContainText('Loading');
  await expect(page.locator('#inventoryTableWrap tbody tr')).toHaveCount(0);
});

test('staff apply rooms from their own Excel sheet, and a blocked bed is refused', async ({ staff, api, world, db }) => {
  await prepare(api);
  const { hetal, leela } = world.people;
  await db("INSERT INTO room_block (roomno, start_date, end_date, status, createdBy, updatedBy, createdAt, updatedAt) VALUES ('21A', CURDATE(), DATE_ADD(CURDATE(), INTERVAL 90 DAY), 'active', 'admin', 'admin', NOW(), NOW())");
  const page = await staff('utsavAdmin', open());
  await tab(page, /Run Allocation/);
  const upload = (rows) => page.locator('#allocationExcelFileInput').setInputFiles(sheet(rows));

  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload Allocation Excel' }).click()]);
  await chooser.setFiles(sheet([{ Person: 'nobody' }]));
  await expect(toast(page)).toContainText('No valid participant card numbers');

  await upload([{ 'Card No': hetal.cardno, Name: hetal.name, Room: '21_A' }, { 'Card No': leela.cardno, Name: leela.name, Room: '20_B' }]);
  await expect(page.locator('#excelImportPreviewWrap')).toContainText('Room 21_A');
  await page.getByRole('button', { name: 'Apply All to Bookings' }).click();
  await expect(toast(page)).toContainText('Blocked during this Utsav: Room 21_A');
  expect(await roomOf(db, leela)).toBeNull();
  await page.locator('#excelImportModal').getByRole('button', { name: 'Cancel' }).click();

  await upload([{ 'Card No': hetal.cardno, Name: hetal.name, Room: '20_A' }, { 'Card No': leela.cardno, Name: leela.name, Room: 'Room 20_B' }]);
  await page.getByRole('button', { name: 'Apply All to Bookings' }).click();
  await expect.poll(() => roomOf(db, leela)).toBe('Room 20_B');
  expect(await roomOf(db, hetal)).toBe('Room 20_A');
  await expect(page.locator('#excelImportModal')).toBeHidden();
});

test('staff read the extra-bedding list for housekeeping, search it, print and download it', async ({ staff, api, world, db }) => {
  await prepare(api);
  await db("UPDATE utsav_room_config SET addl_capacity = 1, notes = 'mattress by the door' WHERE utsavid = 1 AND room_group = '19'");
  await db("INSERT INTO custom_forms (id, title, dept_name, fields, status, slug, event_id, createdBy, createdAt, updatedAt) VALUES (60, 'Flat Host', 'Raj Sharan', '[]', 'active', 'host', 1, 'admin', NOW(), NOW())");
  await db('INSERT INTO custom_form_responses (form_id, cardno, responses, submittedAt, createdAt, updatedAt) VALUES (60, ?, ?, NOW(), NOW(), NOW())', [
    world.people.nitin.cardno,
    JSON.stringify({ flatno: '101', extra_beddings_count: '2', remarks: 'two children' })
  ]);
  const page = await staff('utsavAdmin', open());
  await tab(page, /Housekeeping Extra Beds/);
  await expect(page.locator('#hkGrandTotalBeds')).toHaveText('3');
  await expect(page.locator('#hkRcExtraBeds')).toHaveText('1');
  const report = page.locator('#hkReportContentWrap');
  await expect(row(report, 'Room 19')).toContainText('mattress by the door');
  await expect(row(report, '101')).toContainText(world.people.nitin.name);

  await page.locator('#hkSearchInp').fill('children');
  await expect(report).toContainText('No RC rooms require extra floor beds');
  await page.locator('#hkSearchInp').fill('');
  await page.locator('#hkSectionFilter').selectOption('rc');
  await expect(report).not.toContainText('Resident Flats');
  await page.locator('#hkSectionFilter').selectOption('flats');
  await expect(report).not.toContainText('Inside Ashram RC Rooms');

  const file = await download(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('Housekeeping_Extra_Beds_Report_Event_1.xlsx');
  expect(file.sheets['RC Rooms Extra Beds']).toMatchObject([{ Room: 'Room 19', 'Extra Floor Beds Needed': 1, 'Total Beds': 3 }]);
  expect(file.sheets['Flats Extra Beddings']).toMatchObject([{ 'Extra Beddings Requested': 2, 'Remarks / Special Instructions': 'two children' }]);
  expect(file.sheets.Summary.map((r) => r['Count / Total'])).toEqual([1, 2, 3]);
  await page.getByRole('button', { name: 'Print Checklist' }).click();
});

/** Two women in room 20 and two men in room 19. */
async function beds(db, world, api) {
  const { hetal, leela, dev, kishor } = world.people;
  await join(db, dev);
  await join(db, kishor);
  await prepare(api);
  for (const [p, room] of [[hetal, 'Room 20_A'], [leela, 'Room 20_B'], [dev, 'Room 19_A'], [kishor, 'Room 19_B']]) await give(db, p, room);
}

test('staff move a guest to a free bed and swap two guests', async ({ staff, api, world, db }) => {
  await beds(db, world, api);
  const { hetal, leela, dev, kishor } = world.people;
  const page = await staff('utsavAdmin', open());
  await tab(page, /Allotted Beds/);
  await expect(page.locator('#kpiAllottedTotal')).toHaveText('4');
  await expect(page.locator('#kpiAllottedUncheckedIn')).toHaveText('4');
  const table = page.locator('#allottedBedsTableWrap');
  const switchBed = (p) => row(table, p.name).getByRole('button', { name: 'Switch / Swap' }).click();

  await page.locator('#allottedGenderFilter').selectOption('M');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await page.locator('#allottedGenderFilter').selectOption('all');
  await page.locator('#allottedStatusFilter').selectOption('checkedin');
  await expect(table).toContainText('No allotted beds found');
  await page.locator('#allottedStatusFilter').selectOption('uncheckedin');
  await page.locator('#allottedBuildingFilter').selectOption('RC_OAG');
  await page.locator('#allottedSearch').fill(leela.name);
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.locator('#allottedSearch').fill('');

  await switchBed(hetal);
  await page.getByRole('button', { name: 'Confirm Bed Switch' }).click();
  await expect(toast(page)).toContainText('Please select a vacant bed');
  await page.locator('#swapVacantSelect').selectOption('Room 22_A');
  await page.getByRole('button', { name: 'Confirm Bed Switch' }).click();
  await expect(toast(page)).toHaveText(new RegExp(`moved ${hetal.name} to Room 22_A`));
  expect(await roomOf(db, hetal)).toBe('Room 22_A');
  await expect(row(table, hetal.name)).toContainText('Room 22_A');

  await switchBed(dev);
  await page.locator('input[name="swapModeRadio"][value="swap"]').check();
  await page.getByRole('button', { name: 'Confirm Bed Switch' }).click();
  await expect(toast(page)).toContainText('select or search Person B');
  const find = async (text) => {
    await page.locator('#swapSearchInp').fill(text);
    await page.locator('#swapModeSwapWrap').getByRole('button', { name: 'Find' }).click();
  };
  const preview = page.locator('#swapPreviewResult');
  await find('');
  await expect(preview).toContainText('Please enter mobile or card number');
  await find('0000');
  await expect(preview).toContainText('No allotted participant found');
  await find(leela.cardno);
  await expect(preview).toContainText('Gender Mismatch');
  await page.locator('#swapPartnerSelect').selectOption({ index: 1 });
  await expect(preview).toContainText('Mutual Swap Preview');
  await find(kishor.cardno);
  await expect(preview).toContainText('Found Partner');
  await page.getByRole('button', { name: 'Confirm Bed Switch' }).click();
  await expect(toast(page)).toContainText('Successfully swapped beds');
  expect([await roomOf(db, dev), await roomOf(db, kishor)]).toEqual(['Room 19_B', 'Room 19_A']);

  // Someone else takes the bed while this window is open.
  await switchBed(leela);
  await page.locator('#swapVacantSelect').selectOption('Room 20_A');
  await give(db, hetal, 'Room 20_A');
  await page.getByRole('button', { name: 'Confirm Bed Switch' }).click();
  await expect(toast(page)).toContainText('already occupied');
  expect(await roomOf(db, leela)).toBe('Room 20_B');
  await page.locator('#swapBedModal').getByRole('button', { name: 'Cancel' }).click();

  const file = await download(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('Allotted_Beds_Report_1.xlsx');
  expect(file.first.map((r) => [r.Participant, r['Room & Bed']])).toContainEqual([kishor.name, 'Room 19_A']);
  await page.getByRole('button', { name: 'Print List' }).click();

  await row(table, kishor.name).getByRole('button', { name: /History/ }).click();
  const past = page.locator('#stayHistoryModal');
  await expect(past).toContainText(world.events.utsavNow.name);
  await expect(past).toContainText('Unallocated');
  await past.getByRole('button', { name: 'Close' }).click();
  await expect(past).toBeHidden();
  await row(table, dev.name).getByRole('button', { name: /History/ }).click();
  await expect(past).toContainText('No previous Utsav registrations');
});

test('during the Utsav staff check people in or hand an unused bed to someone else', async ({ staff, world, db }) => {
  const { hetal, leela, dev, payal, kishor } = world.people;
  await join(db, hetal, { utsav: 3, room: 'Room 20_A' });
  await join(db, leela, { utsav: 3, room: 'Room 20_B' });
  await join(db, dev, { utsav: 3, room: 'Room 19_A' });
  await join(db, payal, { utsav: 3 });
  const status = async (p) => (await db('SELECT status FROM utsav_booking WHERE utsavid = 3 AND cardno = ?', [p.cardno]))[0].status;
  const page = await staff('utsavAdmin', open(3));
  await tab(page, /Unchecked-In Beds/);
  await expect(page.locator('#kpiUncheckedInTotal')).toHaveText('3');
  await expect(page.locator('#kpiUncheckedInFemale')).toHaveText('2');
  const table = page.locator('#uncheckedInTableWrap');

  await page.locator('#uncheckedInGenderFilter').selectOption('M');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.locator('#uncheckedInGenderFilter').selectOption('all');
  await page.locator('#uncheckedInPropFilter').selectOption('NAG');
  await expect(table).toContainText('No unchecked-in allocated beds');
  await page.locator('#uncheckedInPropFilter').selectOption('all');
  await page.locator('#uncheckedInTappFilter').selectOption('upvaas');
  await expect(table).toContainText('No unchecked-in allocated beds');
  await page.locator('#uncheckedInTappFilter').selectOption('all');
  await page.locator('#uncheckedInSearch').fill(leela.name);
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.locator('#uncheckedInSearch').fill('');

  page.answer = false;
  await row(table, dev.name).getByRole('button', { name: 'Check In' }).click();
  expect(await status(dev)).toBe('confirmed');
  await row(table, dev.name).getByRole('button', { name: 'Check In' }).click();
  await expect(toast(page)).toContainText('checked in successfully');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  expect(await status(dev)).toBe('checkedin');

  await row(table, hetal.name).getByRole('button', { name: 'Re-Allot' }).click();
  const found = page.locator('#reallotLookupResult');
  const find = async (text) => {
    await page.locator('#reallotSearchInp').fill(text);
    await page.locator('#reallotModal').getByRole('button', { name: 'Find' }).click();
  };
  const confirm = page.getByRole('button', { name: /Confirm & Re-Allot/ });
  await confirm.click();
  await expect(toast(page)).toContainText('select or search a new guest');
  await find('');
  await expect(found).toContainText('Please enter a card number');
  await find('99999999');
  await expect(found).toContainText('No confirmed/checked-in participant');
  await find(kishor.cardno);
  await expect(found).toContainText('Gender Mismatch');
  await find(leela.cardno);
  await confirm.click();
  await expect(toast(page)).toContainText('already has room');
  await page.locator('#reallotWaitingSelect').selectOption(payal.cardno);
  await expect(found).toContainText('Selected from waiting list');
  await find(payal.cardno);
  await expect(found).toContainText('Confirmed Participant');
  await confirm.click();
  await expect(toast(page)).toContainText(`re-allotted from ${hetal.name} to ${payal.name} (Checked-In)`);
  expect(await roomOf(db, hetal, 3)).toBeNull();
  expect(await roomOf(db, payal, 3)).toBe('Room 20_A');
  expect(await status(payal)).toBe('checkedin');

  const file = await download(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('UncheckedIn_Beds_Report_3.xlsx');
  expect(file.first).toMatchObject([{ 'Room & Bed': 'Room 20_B', 'Originally Allotted To': leela.name }]);
  await page.getByRole('button', { name: 'Print List' }).click();
});

test('the page refuses to start without an Utsav', async ({ staff }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/systemRoomAllocation.html');
  await expect.poll(() => page.dialogs).toEqual(['Missing utsavId in URL']);
});

test('refreshing the rooms keeps a room staff blocked for this Utsav', async ({ staff, api, db }) => {
  test.fail(true, 'known: Initialize / Refresh unblocks rooms that staff blocked for this Utsav, although it says nothing is overwritten.');
  await prepare(api);
  await db("UPDATE utsav_room_config SET is_blocked = 1, avail_capacity = 0 WHERE utsavid = 1 AND room_group = '20'");
  const page = await staff('utsavAdmin', open());
  await tab(page, /Initialize/);
  await expect(toast(page)).toContainText('already configured');
  expect((await config(db, '20')).is_blocked).toBe(1);
});

test('a senior woman is offered a ground-floor room while they are empty', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: preparing the rooms gives the ground-floor rooms to men first, so senior women are sent upstairs while ground-floor rooms stay empty.');
  await guests(db, world);
  await prepare(api);
  const page = await staff('utsavAdmin', open());
  await tab(page, /Run Allocation/);
  await tab(page, /Run Smart Allocation/);
  await expect(row(page.locator('#runTableWrap'), world.people.leela.name).locator('.room-inp')).toHaveValue(/^Room (1|2|37|38|39|40)_/);
});

test('the bed letter staff type is kept', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: a room typed as "20B" is saved as "Room 20", so the bed is lost and still shows as free.');
  await prepare(api);
  const page = await staff('utsavAdmin', open());
  await tab(page, /Run Allocation/);
  await tab(page, /Run Smart Allocation/);
  await row(page.locator('#runTableWrap'), world.people.hetal.name).locator('.room-inp').fill('20B');
  await page.locator('#applyAllocBtn').click();
  await expect(toast(page)).toContainText('updated room allocations');
  expect(await roomOf(db, world.people.hetal)).toMatch(/20_?B/);
});

test('two people cannot be given the same bed from a sheet', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: applying rooms accepts the same bed for two people, or a man in a woman\'s room, without a word.');
  await prepare(api);
  const { hetal, leela } = world.people;
  const page = await staff('utsavAdmin', open());
  await tab(page, /Run Allocation/);
  await page.locator('#allocationExcelFileInput').setInputFiles(sheet([{ 'Card No': hetal.cardno, Room: '20_A' }, { 'Card No': leela.cardno, Room: '20_A' }]));
  await page.getByRole('button', { name: 'Apply All to Bookings' }).click();
  await expect(page.locator('#excelImportModal')).toBeHidden({ timeout: 3000 });
  expect(await db("SELECT cardno FROM utsav_booking WHERE utsavid = 1 AND roomno = 'Room 20_A'")).not.toHaveLength(2);
});

test('a guest in a flat is not listed under an ashram building', async ({ staff, world, db }) => {
  test.fail(true, 'known: the unchecked-in list labels guests in flats and hotels as building "NAG".');
  await join(db, world.people.nitin, { utsav: 3, room: 'Flat 101' });
  const page = await staff('utsavAdmin', open(3));
  await tab(page, /Unchecked-In Beds/);
  const line = row(page.locator('#uncheckedInTableWrap'), world.people.nitin.name);
  await expect(line).toContainText('Flat 101');
  await expect(line).not.toContainText('NAG', { timeout: 1000 });
});

test('stay history opens for a name with an apostrophe', async ({ staff, api, world, db }) => {
  test.fail(true, 'known: the History button does nothing for a name with an apostrophe.');
  await db("UPDATE utsav_booking SET status = 'confirmed', roomno = 'Room 19_A' WHERE cardno = ?", [world.people.tricky.cardno]);
  await prepare(api);
  const page = await staff('utsavAdmin', open());
  await tab(page, /Allotted Beds/);
  await page.locator('#allottedBedsTableWrap').getByRole('button', { name: /History/ }).click();
  await expect(page.locator('#stayHistoryModal')).toBeVisible({ timeout: 1000 });
});

test('Rajnandgaon Utsav staff can use the allocation page offered to them', async ({ staff }) => {
  test.fail(true, 'known: the Rajnandgaon Utsav role is shown System Room Allocation but the server refuses every action on it.');
  const page = await staff('utsavAdminRaj', open());
  await tab(page, /Reload Inventory/);
  await expect(page.locator('#inventoryTableWrap')).toContainText('No rooms configured', { timeout: 2000 });
});
