// Rooms and beds as room staff run them: Manage Rooms (block, unblock, block dates, type and gender) and Update Room.
import { test, expect, saw } from '../test.mjs';

const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);
const open = (staff, stored) => staff('roomAdmin', '/admin/room/manageRooms.html', stored);
const room = (page, no) => page.locator(`tr.parent-row[data-room="${no}"]`);
const bed = (page, no) => page.getByRole('row').filter({ hasText: `↳ Bed ${no}` });
const blocks = (db, ...beds) =>
  db('SELECT roomno, start_date, end_date, reason, status FROM room_block WHERE roomno IN (?) ORDER BY roomno, id', [beds]);
const status = async (db, ...beds) =>
  (await db('SELECT roomstatus FROM roomdb WHERE roomno IN (?) ORDER BY roomno', [beds])).map((r) => r.roomstatus);
const bookRoom = async (api, db, who, from, to) => {
  const r = await api('POST', '/admin/stay/bookForMumukshu', { cardno: who.cardno, checkin_date: from, checkout_date: to, room_type: 'nac' }, 'roomAdmin');
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await db('SELECT roomno FROM room_booking WHERE cardno = ? AND checkin = ?', [who.cardno, from]))[0].roomno;
};

test('one click blocks a whole room from today so nobody is put in it, and one click frees it', async ({ staff, world, db, api }) => {
  const page = await open(staff);
  await room(page, '21').getByRole('link', { name: 'Block', exact: true }).click();
  await expect(room(page, '21')).toContainText('blocked');
  await expect(bed(page, '21A')).toContainText('Permanent');
  expect(await status(db, '21A', '21B')).toEqual(['blocked', 'blocked']);
  expect((await blocks(db, '21A', '21B')).map((b) => [b.start_date, b.end_date, b.status])).toEqual([
    [world.today, null, 'active'],
    [world.today, null, 'active']
  ]);
  expect(await bookRoom(api, db, world.people.dev, day(world, 30), day(world, 31))).toMatch(/^22/);

  await room(page, '21').getByRole('link', { name: 'Unblock' }).click();
  await expect(room(page, '21')).toContainText('available');
  expect(await status(db, '21A', '21B')).toEqual(['available', 'available']);
  expect((await blocks(db, '21A', '21B')).map((b) => b.status)).toEqual(['cancelled', 'cancelled']);
  expect(page.dialogs).toEqual([]);
});

test('blocking one bed for dates: what is refused, the warning about a booking, and removing the block', async ({ staff, world, db }) => {
  const page = await open(staff);
  await bed(page, '19A').getByRole('link', { name: 'Block dates' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm Block' });
  await confirm.click();
  await saw(page, /select a start date/i);
  await page.getByLabel('Start Date').fill(day(world, 1));
  await confirm.click();
  await saw(page, /select the last blocked day/i);
  await page.getByLabel('Last blocked day').fill(world.today);
  await confirm.click();
  await saw(page, /cannot be before/i);
  expect(await blocks(db, '19A')).toEqual([]);

  // Hetal is booked into 19A from today, so staff are warned and the box stays open to be read.
  await page.getByLabel('Last blocked day').fill(day(world, 2));
  await page.getByLabel('Reason (optional)').fill('<b>Painting</b>');
  await confirm.click();
  await expect(page.getByText(/Existing booking\(s\) found.*19A/)).toBeVisible();
  await expect(confirm).toBeHidden();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(bed(page, '19A')).toContainText('(future) · <b>Painting</b>');
  await expect(bed(page, '19B')).not.toContainText('Painting');
  expect(await blocks(db, '19A', '19B')).toEqual([
    { roomno: '19A', start_date: day(world, 1), end_date: day(world, 2), reason: '<b>Painting</b>', status: 'active' }
  ]);
  expect(await status(db, '19A')).toEqual(['available']);

  page.answer = false;
  await bed(page, '19A').getByText('✕').click();
  expect(page.dialogs.at(-1)).toMatch(/Remove block on bed 19A/);
  await expect(bed(page, '19A')).toContainText('Painting');
  await bed(page, '19A').getByText('✕').click();
  await expect(bed(page, '19A')).toContainText('available');
  expect((await blocks(db, '19A'))[0].status).toBe('cancelled');
});

test('a whole room for one day, a permanent block that cannot start later, and Unblock asks before dropping dates', async ({ staff, world, db }) => {
  const page = await open(staff);
  await room(page, '20').getByRole('link', { name: 'Block dates' }).click();
  await expect(page.getByText('Block Room: Room 20')).toBeVisible();
  await page.getByLabel('Start Date').fill(world.today);
  await page.getByLabel('Last blocked day').fill(world.today);
  await page.getByRole('button', { name: 'Confirm Block' }).click();
  await expect(bed(page, '20B')).toContainText('(1 day)');
  expect((await blocks(db, '20A', '20B')).map((b) => b.roomno)).toEqual(['20A', '20B']);

  await room(page, '49').getByRole('link', { name: 'Block dates' }).click();
  await page.getByLabel('Permanent').check();
  await expect(page.getByLabel('Last blocked day')).toBeHidden();
  await page.getByLabel('Start Date').fill(day(world, 3));
  await page.getByRole('button', { name: 'Confirm Block' }).click();
  await saw(page, /Permanent blocks must start today or earlier/);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await blocks(db, '49A', '49B')).toEqual([]);

  page.answer = false;
  await room(page, '20').getByRole('link', { name: 'Unblock' }).click();
  expect(page.dialogs.at(-1)).toMatch(/Remove the dated block\(s\) on 20A, 20B/);
  await expect(room(page, '20')).toContainText('blocked');
  await room(page, '20').getByRole('link', { name: 'Unblock' }).click();
  await expect(room(page, '20')).toContainText('available');
  expect((await blocks(db, '20A', '20B')).map((b) => b.status)).toEqual(['cancelled', 'cancelled']);
});

test('bulk block and unblock act only on the beds on screen and keep dated blocks planned for later', async ({ staff, world, db }) => {
  await db(
    "INSERT INTO room_block (roomno, start_date, end_date, status, createdBy, updatedBy, createdAt, updatedAt) VALUES ('22A', ?, ?, 'active', 'admin', 'admin', NOW(), NOW())",
    [day(world, 20), day(world, 21)]
  );
  const page = await open(staff);
  const all = page.locator('#selectAllCheckbox');
  await page.getByPlaceholder('Search...').fill('Room 22');
  await expect(room(page, '21')).toBeHidden();
  await all.check();
  await expect(page.getByText('2 bed(s) selected')).toBeVisible();

  await page.getByRole('button', { name: 'Bulk Block' }).click();
  await expect(page.getByText('Block Room: 2 Selected Beds')).toBeVisible();
  await page.getByLabel('Permanent').check();
  await page.getByLabel('Start Date').fill(world.today);
  await page.getByRole('button', { name: 'Confirm Block' }).click();
  // Bhavin holds 22A next week, so the box stays open with a warning.
  await expect(page.getByText(/Existing booking\(s\) found.*22A/)).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(room(page, '22')).toContainText('blocked');
  expect(await status(db, '22A', '22B')).toEqual(['blocked', 'blocked']);
  expect(await blocks(db, '21A', '21B')).toEqual([]);

  await all.check();
  page.answer = false;
  await page.getByRole('button', { name: 'Bulk Unblock' }).click();
  expect(page.dialogs.at(-1)).toMatch(/Unblock the 2 selected bed\(s\)/);
  expect(await status(db, '22A', '22B')).toEqual(['blocked', 'blocked']);
  await page.getByRole('button', { name: 'Bulk Unblock' }).click();
  await saw(page, /cancelled current blocks for 2 beds/);
  await expect(room(page, '22')).toContainText('available');
  expect(await status(db, '22A', '22B')).toEqual(['available', 'available']);
  expect((await blocks(db, '22A')).map((b) => [b.end_date, b.status])).toEqual([
    [day(world, 21), 'active'],
    [null, 'cancelled']
  ]);
});

test('staff narrow the list by block, type and gender, and tick or fold single rooms', async ({ staff, world, db }) => {
  await db(
    "INSERT INTO room_block (roomno, start_date, end_date, status, createdBy, updatedBy, createdAt, updatedAt) VALUES ('19A', ?, NULL, 'active', 'admin', 'admin', NOW(), NOW()), ('49A', ?, ?, 'active', 'admin', 'admin', NOW(), NOW())",
    [world.today, world.today, day(world, 1)]
  );
  const page = await open(staff);
  const rooms = () => page.locator('tr.parent-row:visible').evaluateAll((rows) => rows.map((r) => r.dataset.room));
  await page.getByLabel('Block Type:').selectOption('permanent');
  await expect.poll(rooms).toEqual(['19']);
  await expect(room(page, '19')).toContainText('partially blocked (1/2)');
  await expect(bed(page, '19B')).toHaveCount(0);
  await page.getByLabel('Block Type:').selectOption('temp');
  await expect.poll(rooms).toEqual(['49']);
  await page.getByLabel('Block Type:').selectOption('available');
  await expect(bed(page, '19A')).toHaveCount(0);
  await expect(bed(page, '19B')).toBeVisible();
  await page.getByLabel('Block Type:').selectOption('all');
  await page.getByLabel('Room Type:').selectOption('ac');
  await expect.poll(async () => (await rooms()).sort()).toEqual(['39', '40', '51', '52']);
  await page.getByLabel('Gender:').selectOption('SCF');
  await expect.poll(rooms).toEqual(['39']);
  await page.getByLabel('Room Type:').selectOption('all');
  await page.getByLabel('Gender:').selectOption('all');

  const roomBox = room(page, '22').getByRole('checkbox');
  await roomBox.check();
  await expect(page.getByText('2 bed(s) selected')).toBeVisible();
  await bed(page, '22B').getByRole('checkbox').uncheck();
  await expect(roomBox).not.toBeChecked();
  await expect(page.getByText('1 bed(s) selected')).toBeVisible();
  await roomBox.check();
  await roomBox.uncheck();
  await expect(page.getByRole('button', { name: 'Bulk Block' })).toBeHidden();

  await room(page, '22').getByText('Room 22').click();
  await expect(bed(page, '22A')).toBeHidden();
  await page.getByPlaceholder('Search...').fill('22');
  await expect(bed(page, '22A')).toBeHidden();
  await room(page, '22').getByText('Room 22').click();
  await expect(bed(page, '22A')).toBeVisible();
});

test('changing a room type and gender saves every bed, and a half failure says which bed was not saved', async ({ staff, db, stack }) => {
  const page = await open(staff);
  const beds = () => db("SELECT roomno, roomtype, gender FROM roomdb WHERE roomno IN ('19A','19B') ORDER BY roomno");
  const box = page.locator('#updateRoomModal');
  await room(page, '19').getByTitle('Update Room Details').click();
  await expect(box.locator('#modalUpdateRoomType')).toHaveValue('nac');
  await expect(box.locator('#modalUpdateGender')).toHaveValue('F');
  await box.getByRole('button', { name: 'Cancel' }).click();
  await expect(box).toBeHidden();

  await stack.control('POST /network', { mode: 'down', match: '/update_room/19A' });
  await room(page, '19').getByTitle('Update Room Details').click();
  await box.locator('#modalUpdateRoomType').selectOption('ac');
  await box.getByRole('button', { name: 'Update' }).click();
  await saw(page, /Error on bed 19A: Network error/);
  await expect(box).toBeVisible();
  expect((await beds()).map((b) => b.roomtype)).toEqual(['nac', 'nac']);

  await stack.control('POST /network', { mode: 'down', match: '/update_room/19B' });
  await box.getByRole('button', { name: 'Update' }).click();
  await saw(page, /Bed 19B failed: Network error\nSaved: 19A\nNot saved: 19B/);
  await expect(room(page, '19')).toContainText('ac / nac');
  expect((await beds()).map((b) => b.roomtype)).toEqual(['ac', 'nac']);

  await stack.control('POST /network', { mode: 'up' });
  await room(page, '19').getByTitle('Update Room Details').click();
  await box.locator('#modalUpdateRoomType').selectOption('ac');
  await box.locator('#modalUpdateGender').selectOption('SCF');
  await box.getByRole('button', { name: 'Update' }).click();
  await saw(page, /success/i);
  await expect(box).toBeHidden();
  await expect(room(page, '19')).toContainText('SCF');
  expect(await beds()).toEqual([
    { roomno: '19A', roomtype: 'ac', gender: 'SCF' },
    { roomno: '19B', roomtype: 'ac', gender: 'SCF' }
  ]);
});

test('the Update Room page saves one bed and refuses a bed that does not exist', async ({ staff, db }) => {
  const page = await staff('officeAdmin', '/admin/room/updateRoom.html?roomno=20A&roomtype=nac&gender=F');
  await expect(page.getByLabel('Room No:')).toHaveValue('20A');
  await page.getByLabel('Room Type:').selectOption('ac');
  await page.getByLabel('Gender:').selectOption('M');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.waitForURL('**/manageRooms.html');
  await saw(page, /success/i);
  expect(await db("SELECT roomtype, gender FROM roomdb WHERE roomno IN ('20A','20B') ORDER BY roomno")).toEqual([
    { roomtype: 'ac', gender: 'M' },
    { roomtype: 'nac', gender: 'F' }
  ]);

  await page.goto(new URL('updateRoom.html?roomno=99Z&roomtype=nac&gender=F', page.url()).href);
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, /^Error: .*not found/i);
});

test('the Update Room page says so when the server cannot be reached', async ({ staff, stack }) => {
  const page = await staff('roomAdmin', '/admin/room/updateRoom.html?roomno=20A&roomtype=nac&gender=F');
  await stack.control('POST /network', { mode: 'down', match: '/update_room' });
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, /An error occurred/);
});

test('when the server fails, staff are told and nothing changes on screen', async ({ staff, stack, db }) => {
  const page = await open(staff);
  await expect(room(page, '21')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/room_block' });
  await room(page, '21').getByRole('link', { name: 'Block', exact: true }).click();
  await saw(page, /An error occurred/);
  await bed(page, '21A').getByRole('link', { name: 'Block dates' }).click();
  await page.getByLabel('Start Date').fill('2030-01-01');
  await page.getByLabel('Last blocked day').fill('2030-01-02');
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Confirm Block' }).click();
  await saw(page, /An error occurred/);
  await expect(page.getByRole('button', { name: 'Confirm Block' })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('#selectAllCheckbox').check();
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Bulk Unblock' }).click();
  await saw(page, /An error occurred/);
  await expect(page.getByRole('button', { name: 'Bulk Unblock' })).toBeEnabled();
  await expect(room(page, '21')).toContainText('available');
  expect(await db('SELECT id FROM room_block')).toEqual([]);

  await stack.control('POST /network', { mode: 'down', match: '/room_list' });
  await page.reload();
  await saw(page, /Failed to load room list/);
});

test('other roles and an expired sign-in cannot block or change rooms', async ({ staff, api, db }) => {
  for (const role of ['housekeepingAdmin', 'foodAdmin']) {
    expect((await api('POST', '/admin/stay/room_block', { roomno: '21A', start_date: '2030-01-01', end_date: '2030-01-02' }, role)).status).toBe(401);
    expect((await api('PUT', '/admin/stay/update_room/21A', { roomtype: 'ac', gender: 'M' }, role)).status).toBe(401);
  }
  const page = await open(staff, { token: 'expired' });
  await saw(page, /Error: Unauthorized/);
  await expect(page.locator('tr.parent-row')).toHaveCount(0);
  expect(await db('SELECT id FROM room_block')).toEqual([]);
});

test('a second staff member blocking an already blocked room sees it blocked', async ({ staff, db }) => {
  test.fail(true, 'known: pressing Block on a room a colleague just blocked changes nothing on screen and says nothing');
  const first = await open(staff);
  const second = await open(staff);
  await room(second, '21').waitFor();
  await room(first, '21').getByRole('link', { name: 'Block', exact: true }).click();
  await expect(room(first, '21')).toContainText('blocked');
  const answered = second.waitForResponse((r) => r.url().includes('/room_block/bulk'));
  await room(second, '21').getByRole('link', { name: 'Block', exact: true }).click();
  await answered;
  expect((await db('SELECT id FROM room_block')).length, 'no second copy of the block').toBe(2);
  await expect(room(second, '21')).toContainText('blocked', { timeout: 2000 });
});
