// Changing the room of a booking from the reports page, including swapping with whoever is already there.
import { test, expect } from '../test.mjs';

const day = (n) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const change = (id) => `/admin/room/updateRoomBooking.html?bookingid=${id}`;
const rooms = (page) => page.getByLabel('New Room No:');
const move = (page) => page.getByLabel('Move to');
const submit = (page) => page.getByRole('button', { name: 'Submit' });
const clash = (page) => page.locator('#clash');
const said = (page, message) => expect.poll(() => page.dialogs.at(-1)).toContain(message);
const roomOf = async (db, id) => (await db('SELECT roomno FROM room_booking WHERE bookingid = ?', [id]))[0].roomno;

async function insert(db, { id, cardno, roomno, from, to, status = 'pending checkin', gender = 'F' }) {
  await db(
    `INSERT INTO room_booking (bookingid, cardno, roomno, checkin, checkout, nights, roomtype, gender, status, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 'nac', ?, ?, 'test', NOW(), NOW())`,
    [id, cardno, roomno, day(from), day(to), to - from, gender, status]
  );
  return id;
}

test('the pencil on the report changes the room and returns to the same list', async ({ staff, world, db, sent }) => {
  const { hetal } = world.people;
  const id = world.bookings.hetalStay;
  const page = await staff('roomAdmin', '/admin/room/roomReports.html');
  const row = page.locator('#reportTableBody tr').filter({ hasText: hetal.name });
  await page.getByLabel('End Date:').fill(day(4));
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click();
  await row.getByRole('link', { name: '✎' }).click();

  await expect(page.getByLabel('Booking ID:')).toHaveValue(id);
  await expect(page.getByLabel('Booking ID:')).not.toBeEditable();
  await expect(rooms(page).locator('optgroup[label="Free"] option')).toHaveText(['19A', '19B', '20A', '20B', '49A', '49B']);
  await rooms(page).selectOption('20B');
  await expect(clash(page)).toBeHidden();
  await submit(page).click();
  await page.waitForURL(/roomReports\.html/);
  expect(page.dialogs.at(-1)).toContain('Click OK to go back to Room Reports.');
  await expect(page.getByLabel('End Date:')).toHaveValue(day(4));
  await expect(row).toContainText('20B');
  expect(await roomOf(db, id)).toBe('20B');
  await expect.poll(async () => (await sent()).whatsapp.find((m) => m.template === 'room_number_updated')?.text).toContain('20B');
});

test("a taken room can be given by moving its guest, here into the room that is freed", async ({ staff, world, db, sent }) => {
  const { asha, hetal } = world.people;
  const id = world.bookings.hetalStay;
  const other = await insert(db, { id: 'room-desk-other', cardno: asha.cardno, roomno: '19B', from: 0, to: 2, status: 'checkedin' });
  const page = await staff('roomAdmin', change(id));
  await expect(rooms(page).locator('optgroup[label="Taken"] option')).toHaveText([`19B - ${asha.name}`]);
  await rooms(page).selectOption('19B');
  await expect(clash(page)).toContainText(`${asha.name} is checked in to 19B`);
  await move(page).selectOption('19A');
  page.answer = false;
  await submit(page).click();
  await said(page, 'Click OK to go back to Room Reports.');
  expect(page.url()).toContain('updateRoomBooking');
  expect(await roomOf(db, id)).toBe('19B');
  expect(await roomOf(db, other)).toBe('19A');
  await expect.poll(async () => (await sent()).whatsapp.filter((m) => m.template === 'room_number_updated').length).toBe(2);
  expect(JSON.stringify((await sent()).whatsapp)).toContain(hetal.phone);
});

test('a guest with nowhere to go blocks the change', async ({ staff, world, db }) => {
  const { asha, pooja } = world.people;
  await insert(db, { id: 'room-desk-other', cardno: asha.cardno, roomno: '19B', from: 0, to: 6 });
  await insert(db, { id: 'room-desk-third', cardno: pooja.cardno, roomno: '19A', from: 4, to: 6 });
  await db("UPDATE roomdb SET roomstatus = (SELECT s FROM (SELECT roomstatus AS s FROM roomdb WHERE roomno = '23A') x) WHERE roomno IN ('20A','20B','49A','49B')");
  const page = await staff('roomAdmin', change(world.bookings.hetalStay));
  await rooms(page).selectOption('19B');
  await expect(clash(page)).toContainText(`${asha.name} is in 19B`);
  await expect(clash(page)).toContainText('Cannot be moved');
  await expect(submit(page)).toBeDisabled();
  await rooms(page).selectOption('19A');
  await expect(submit(page)).toBeEnabled();
});

test('if a colleague moved the guests meanwhile, staff are told and shown the new picture', async ({ staff, world, db }) => {
  const id = world.bookings.hetalStay;
  const other = await insert(db, { id: 'room-desk-other', cardno: world.people.asha.cardno, roomno: '19B', from: 0, to: 2 });
  const page = await staff('roomAdmin', change(id));
  await rooms(page).selectOption('19B');
  await move(page).selectOption('20A');
  await db("UPDATE room_booking SET roomno = '49A' WHERE bookingid = ?", [other]);
  await submit(page).click();
  await said(page, 'Error: The guests in room 19B have changed. Please pick the room again.');
  await expect(rooms(page).locator('optgroup[label="Taken"] option')).toHaveText([`49A - ${world.people.asha.name}`]);
  await expect(clash(page)).toBeHidden();
  expect(await roomOf(db, id)).toBe('19A');
});

test("names show as typed in the room list", async ({ staff, world, db }) => {
  const { tricky } = world.people;
  await insert(db, { id: 'room-desk-tricky', cardno: tricky.cardno, roomno: '22B', from: -1, to: 2, gender: 'M' });
  const page = await staff('roomAdmin', change(world.bookings.vikramStay));
  await expect(rooms(page).locator('option[value="22B"]')).toHaveText(`22B - ${tricky.name}`);
  await rooms(page).selectOption('22B');
  await expect(clash(page)).toContainText(`${tricky.name} is in 22B`);
  await expect(clash(page).locator('b')).toHaveCount(0);
});

test('pressing Submit twice moves the guest once', async ({ staff, stack, world, db, sent }) => {
  const page = await staff('roomAdmin', change(world.bookings.hetalStay));
  await rooms(page).selectOption('20A');
  await stack.control('POST /network', { mode: 'slow', ms: 1000, match: '/update_room_booking' });
  await submit(page).dblclick();
  await page.waitForURL(/roomReports\.html/);
  expect(page.dialogs).toHaveLength(1);
  expect(await roomOf(db, world.bookings.hetalStay)).toBe('20A');
  await expect.poll(async () => (await sent()).whatsapp.filter((m) => m.template === 'room_number_updated').length).toBe(1);
});

test('problems loading or saving a room are explained', async ({ staff, stack, world, db }) => {
  const id = world.bookings.hetalStay;
  await insert(db, { id: 'room-desk-other', cardno: world.people.asha.cardno, roomno: '19B', from: 0, to: 2 });
  const page = await staff('roomAdmin', change('nothing-like-this'));
  await said(page, 'Error: Booking not found');

  const open = () => page.goto(process.env.E2E_PANEL_URL + change(id));
  await open();
  await stack.control('POST /network', { mode: 'down', match: '/available_rooms/room-desk-other' });
  await rooms(page).selectOption('19B');
  await expect(clash(page)).toHaveText('Could not load rooms for the guest in 19B. Reload the page to try again.');
  await expect(submit(page)).toBeDisabled();

  await stack.control('POST /network', { mode: 'down', match: '/update_room_booking' });
  await rooms(page).selectOption('20A');
  await submit(page).click();
  await said(page, 'An error occurred while updating the booking.');
  await stack.control('POST /network', { mode: 'up' });

  await page.evaluate(() => sessionStorage.setItem('token', 'no.longer.good'));
  const before = page.dialogs.length;
  await submit(page).click();
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(before);
  expect(await roomOf(db, id)).toBe('19A');
});

test('staff are told when no room of that kind can be offered', async ({ staff, world, db }) => {
  await db("UPDATE roomdb SET roomstatus = (SELECT s FROM (SELECT roomstatus AS s FROM roomdb WHERE roomno = '23A') x) WHERE gender = 'F'");
  const page = await staff('roomAdmin', change(world.bookings.hetalStay));
  await said(page, 'Error: No available rooms found matching the selected booking.');
  await expect(rooms(page).locator('option')).toHaveCount(0);
});

test('kiosk and gate staff cannot move a guest', async ({ world, db, api, watched }) => {
  const id = world.bookings.hetalStay;
  for (const role of ['kioskAdmin', 'gateAdmin']) {
    expect([401, 403]).toContain((await api('PUT', '/admin/stay/update_room_booking', { bookingid: id, roomno: '20A' }, role)).status);
  }
  expect(await roomOf(db, id)).toBe('19A');
});
