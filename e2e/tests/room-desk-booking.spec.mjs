// Booking rooms and flats from the staff panel, one person or a group, and looking a card's bookings up.
import { test, expect } from '../test.mjs';

const url = (name) => `/admin/room/${name}.html`;
const day = (n) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const WOMEN = ['19A', '19B', '20A', '20B', '49A', '49B'];
const MEN = ['21A', '21B', '22A', '22B', '50A', '50B'];

const rooms = (db, cardno) =>
  db(
    `SELECT bookingid, roomno, roomtype, nights, status, DATE_FORMAT(checkin, '%Y-%m-%d') AS checkin FROM room_booking
     WHERE cardno = ? AND status <> 'checkedout' ORDER BY checkin`,
    [cardno]
  );
const flats = (db, cardno) =>
  db(`SELECT bookingid, flatno, nights, status FROM flat_booking WHERE cardno = ? AND status <> 'checkedout'`, [cardno]);
const money = async (db, bookingid) =>
  (await db('SELECT amount, discount, status FROM transactions WHERE bookingid = ?', [bookingid])).map((t) => ({
    amount: Number(t.amount),
    discount: Number(t.discount),
    status: t.status
  }));
const count = async (db) =>
  (await db('SELECT (SELECT COUNT(*) FROM room_booking) + (SELECT COUNT(*) FROM flat_booking) AS n'))[0].n;
const block = (db, gender) =>
  db(
    `UPDATE roomdb SET roomstatus = (SELECT s FROM (SELECT roomstatus AS s FROM roomdb WHERE roomno = '23A') x) WHERE gender = ?`,
    [gender]
  );

/** Presses a button whose answer is a message box followed by a fresh page, and returns the message. */
async function submit(page, name = 'Submit') {
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name }).click();
  await reloaded;
  return page.dialogs.at(-1);
}

async function fillRoom(page, { mobile = '', card = '', from, to, type, floor }) {
  await page.getByLabel('Enter Mobile No:').fill(mobile);
  await page.getByLabel('Or Card No:').fill(card);
  if (from !== undefined) await page.getByLabel('Check-in Date:').fill(day(from));
  if (to !== undefined) await page.getByLabel('Check-out Date:').fill(day(to));
  if (type) await page.getByLabel('Room Type:').selectOption({ label: type });
  if (floor) await page.getByLabel('Floor Preference:').selectOption({ label: floor });
}

async function fillFlat(page, { mobile, from, to, flat }) {
  await expect(page.getByLabel('Flat No:').locator('option')).toHaveText(['101', '102']);
  await page.getByLabel('Guest Mobile No:').fill(mobile);
  await page.getByLabel('Check-in Date:').fill(day(from));
  await page.getByLabel('Check-out Date:').fill(day(to));
  await page.getByLabel('Flat No:').selectOption(flat);
}

const rows = (page) => page.locator('#bookingTableBody tr');
const cell = (row, name) => row.getByPlaceholder(name);
async function addGuest(page, index, person) {
  if ((await rows(page).count()) <= index) await page.getByRole('button', { name: '+ Add Row' }).click();
  const row = rows(page).nth(index);
  await cell(row, 'Mobile No').fill(person.phone);
  await expect(cell(row, 'Card No')).toHaveValue(person.cardno);
  return row;
}
const stayDates = async (page, from, to) => {
  await expect(page.getByLabel('Check-out Date:')).not.toHaveValue(''); // the page fills in a week first
  await page.getByLabel('Check-in Date:').fill(day(from));
  await page.getByLabel('Check-out Date:').fill(day(to));
};
const bookAll = (page) => page.getByRole('button', { name: 'Submit Bookings' }).click();
const said = (page, message) => expect.poll(() => page.dialogs.at(-1)).toEqual(message);

test('from the room menu, a week is booked by mobile number and charged at the office', async ({ staff, world, db, sent }) => {
  const { asha } = world.people;
  const page = await staff('roomAdmin', url('index'));
  await page.getByRole('link', { name: 'New Room Booking' }).click();
  await expect(page.getByLabel('Check-in Date:')).toHaveValue(day(0));
  await expect(page.getByLabel('Check-out Date:')).toHaveValue(day(7));
  await fillRoom(page, { mobile: asha.phone });
  expect(await submit(page)).toBe('Booking successful');

  const [booking] = await rooms(db, asha.cardno);
  expect(booking).toMatchObject({ nights: 7, status: 'pending', checkin: day(0), roomtype: 'nac' });
  expect(WOMEN).toContain(booking.roomno);
  expect(await money(db, booking.bookingid)).toEqual([{ amount: 4900, discount: 0, status: 'cash pending' }]);
  await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain(asha.phone);
  await expect.poll(async () => JSON.stringify((await sent()).email)).toContain('asha@example.invalid');
});

test('by card number, an A.C. stay on the ground floor gets a ground floor room', async ({ staff, world, db }) => {
  const { dev } = world.people;
  await db("INSERT INTO roomdb (roomno, roomtype, gender, roomstatus, updatedBy) SELECT '3A', 'ac', 'M', roomstatus, 'test' FROM roomdb WHERE roomno = '52A'");
  const page = await staff('officeAdmin', url('roomBooking'));
  await fillRoom(page, { card: dev.cardno, from: 1, to: 3, type: 'A.C.', floor: 'Ground' });
  expect(await submit(page)).toBe('Booking successful');
  const [booking] = await rooms(db, dev.cardno);
  expect(booking).toMatchObject({ roomno: '3A', roomtype: 'ac', nights: 2 });
  // The mark the member app reads to say "ground floor".
  expect((await db('SELECT gender FROM room_booking WHERE bookingid = ?', [booking.bookingid]))[0].gender).toBe('SCM');
  expect(await money(db, booking.bookingid)).toEqual([{ amount: 2200, discount: 0, status: 'cash pending' }]);
});

test('room credit pays for the stay first', async ({ staff, world, db }) => {
  const { pooja } = world.people;
  const page = await staff('roomAdmin', url('roomBooking'));
  await fillRoom(page, { card: pooja.cardno, from: 1, to: 8 });
  expect(await submit(page)).toBe('Booking successful');
  const [booking] = await rooms(db, pooja.cardno);
  expect(booking.status).toBe('pending checkin');
  const [charge] = await money(db, booking.bookingid);
  expect(charge).toMatchObject({ amount: 0, discount: 4900 });
  const [{ credits }] = await db('SELECT credits FROM card_db WHERE cardno = ?', [pooja.cardno]);
  expect((typeof credits === 'string' ? JSON.parse(credits) : credits).room).toBe(100);
});

test('same-day visits are free, and one night on the Utsav edge is waitlisted', async ({ staff, world, db }) => {
  const { asha, dev } = world.people;
  const page = await staff('roomAdmin', url('roomBooking'));
  await fillRoom(page, { card: asha.cardno, from: 1, to: 1 });
  expect(await submit(page)).toBe('Booking successful');
  const [visit] = await rooms(db, asha.cardno);
  expect(visit).toMatchObject({ roomno: 'NA', nights: 0, status: 'pending checkin' });
  expect(await money(db, visit.bookingid)).toEqual([]);

  await fillRoom(page, { card: dev.cardno, from: 38, to: 39 });
  expect(await submit(page)).toBe('Booking successful');
  const [waiting] = await rooms(db, dev.cardno);
  expect(waiting.status).toBe('waiting');
  expect(await money(db, waiting.bookingid)).toEqual([]);
});

test('a room booking is refused with the reason, and nothing is saved', async ({ staff, world, db }) => {
  const { asha, hetal } = world.people;
  const page = await staff('roomAdmin', url('roomBooking'));
  const before = await count(db);

  await page.getByRole('button', { name: 'Submit' }).click();
  await said(page, 'Please specify Mobile No. or Card No.');

  await fillRoom(page, { card: '0000' });
  expect(await submit(page)).toBe('Error: User not found');
  await fillRoom(page, { card: asha.cardno, from: 5, to: 2 });
  expect(await submit(page)).toBe('Error: Invalid date');
  await fillRoom(page, { card: hetal.cardno, from: 1, to: 2 });
  expect(await submit(page)).toBe('Error: Room already booked');
  await block(db, 'F');
  await fillRoom(page, { card: asha.cardno, from: 1, to: 2 });
  expect(await submit(page)).toBe('Error: No beds available');
  expect(await count(db)).toBe(before);
});

test('room and flat booking say so when the server is away or the login is no longer good', async ({ staff, stack, world, db }) => {
  const { asha } = world.people;
  const page = await staff('roomAdmin', url('roomBooking'));
  const before = await count(db);

  await stack.control('POST /network', { mode: 'down', match: '/stay/book' });
  await fillRoom(page, { card: asha.cardno });
  expect(await submit(page)).toBe('An error occurred while booking. Please try again.');
  await page.goto(process.env.E2E_PANEL_URL + url('flatBooking'));
  await fillFlat(page, { mobile: asha.phone, from: 1, to: 2, flat: '101' });
  expect(await submit(page)).toBe('An error occurred. Please try again.');
  await stack.control('POST /network', { mode: 'up' });

  await fillFlat(page, { mobile: asha.phone, from: 1, to: 2, flat: '101' });
  await page.evaluate(() => sessionStorage.setItem('token', 'no.longer.good'));
  expect(await submit(page)).toMatch(/^Error: /);
  expect(await count(db)).toBe(before);
});

test('other staff cannot book rooms or flats, even by calling the server', async ({ world, db, api, watched }) => {
  const { asha } = world.people;
  const before = await count(db);
  const stay = { checkin_date: day(1), checkout_date: day(2) };
  for (const role of ['kioskAdmin', 'gateAdmin', 'housekeepingAdmin']) {
    for (const [path, body] of [
      ['/admin/stay/bookForMumukshu', { ...stay, cardno: asha.cardno, room_type: 'nac' }],
      [`/admin/stay/bookFlat/${asha.phone}`, { ...stay, flat_no: 101 }],
      ['/admin/stay/bulk_book', { ...stay, bookings: [{ cardno: asha.cardno, room_type: 'nac' }] }]
    ]) {
      expect([401, 403], `${role} ${path}`).toContain((await api('POST', path, body, role)).status);
    }
  }
  expect(await count(db)).toBe(before);
});

test('pressing Submit twice books the person only once', async ({ staff, stack, world, db }) => {
  test.fail(true, 'known: two quick presses on Room Booking make two bookings and two charges');
  const { asha } = world.people;
  const page = await staff('roomAdmin', url('roomBooking'));
  await fillRoom(page, { card: asha.cardno });
  await stack.control('POST /network', { mode: 'slow', ms: 1000, match: '/stay/bookForMumukshu' });
  const answers = [];
  page.on('response', (r) => r.url().includes('/stay/bookForMumukshu') && r.request().method() === 'POST' && answers.push(r.status()));
  await page.getByRole('button', { name: 'Submit' }).dblclick();
  await expect.poll(() => page.dialogs.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await rooms(db, asha.cardno)).length, { timeout: 3000 }).toBeGreaterThan(0);
  expect(await rooms(db, asha.cardno)).toHaveLength(1);
});

test('staff are told when a booking goes over 9 nights in 30 days', async ({ staff, world }) => {
  test.fail(true, 'known: the 9-night warning the server sends is never shown to staff');
  const { raj } = world.people;
  const page = await staff('roomAdmin', url('roomBooking'));
  await fillRoom(page, { card: raj.cardno, from: 1, to: 3 });
  expect(await submit(page)).toContain('9-night');
});

test('a guest is booked into a flat, charged per night, and the owner is told', async ({ staff, world, db, sent }) => {
  const { asha, nitin } = world.people;
  const page = await staff('roomAdmin', url('index'));
  await page.getByRole('link', { name: 'New Flat Booking' }).click();
  await fillFlat(page, { mobile: asha.phone, from: 1, to: 3, flat: '101' });
  expect(await submit(page)).toBe('Booking successful');

  const [booking] = await flats(db, asha.cardno);
  expect(booking).toMatchObject({ flatno: 101, nights: 2, status: 'pending' });
  expect(await money(db, booking.bookingid)).toEqual([{ amount: 1400, discount: 0, status: 'cash pending' }]);
  for (const person of [asha, nitin]) {
    await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain(person.phone);
  }
});

test('the owner stays in their own flat for free', async ({ staff, world, db }) => {
  const { nitin } = world.people;
  const page = await staff('roomAdmin', url('flatBooking'));
  await fillFlat(page, { mobile: nitin.phone, from: 1, to: 3, flat: '101' });
  expect(await submit(page)).toBe('Booking successful');
  const [booking] = await flats(db, nitin.cardno);
  expect(booking.status).toBe('pending checkin');
  expect((await money(db, booking.bookingid)).reduce((sum, t) => sum + t.amount, 0)).toBe(0);
});

test('a flat booking is refused with the reason, and nothing is saved', async ({ staff, world, db }) => {
  const { hetal } = world.people;
  const page = await staff('roomAdmin', url('flatBooking'));
  const before = await count(db);
  for (const [mobile, from, to, message] of [
    ['5999999999', 1, 2, 'Error: User not found'],
    [hetal.phone, 15, 16, 'Error: Flat already booked for one or more mumukshus during selected dates'],
    [hetal.phone, 1, 2, 'Error: Room already booked'],
    [hetal.phone, 9, 8, 'Error: Invalid date']
  ]) {
    await fillFlat(page, { mobile, from, to, flat: '102' });
    expect(await submit(page)).toBe(message);
  }
  expect(await count(db)).toBe(before);
});

test('staff are told when the list of flats cannot be loaded', async ({ staff, stack }) => {
  const page = await staff('roomAdmin', url('index'));
  await stack.control('POST /network', { mode: 'down', match: '/stay/flat_list' });
  await page.getByRole('link', { name: 'New Flat Booking' }).click();
  await said(page, 'Failed to fetch flat list. Please try again.');
});

test('no flat is picked until staff pick one', async ({ staff }) => {
  test.fail(true, 'known: the first flat is already selected, so a booking can go to flat 101 without anyone choosing it');
  const page = await staff('roomAdmin', url('flatBooking'));
  await expect(page.getByLabel('Flat No:').locator('option')).not.toHaveCount(1);
  await expect(page.getByLabel('Flat No:')).toHaveValue('', { timeout: 1000 });
});

test('a group is booked in one go, each with their own room and charge', async ({ staff, world, db, sent }) => {
  const { leela, tricky, dev } = world.people;
  const page = await staff('roomAdmin', url('index'));
  await page.getByRole('link', { name: 'Bulk Room Booking' }).click();
  await stayDates(page, 1, 3);

  const first = await addGuest(page, 0, dev);
  await addGuest(page, 1, leela);
  await expect(cell(rows(page).nth(1), 'Gender')).toHaveValue(/^F \(Senior - 6\d\)$/);
  await expect(cell(rows(page).nth(1), 'Center')).toHaveValue('Mumbai');
  await expect(cell(rows(page).nth(1), 'Res Status')).not.toHaveValue('');
  await addGuest(page, 2, tricky);
  await expect(cell(rows(page).nth(2), 'Name')).toHaveValue(tricky.name);
  await first.getByRole('button', { name: 'Remove' }).click();
  await expect(rows(page).locator('td:first-child')).toHaveText(['1', '2']);
  await bookAll(page);

  const result = page.locator('#alert');
  await expect(result).toContainText('Successfully booked rooms for 2 guests');
  const [hers] = await rooms(db, leela.cardno);
  const [his] = await rooms(db, tricky.cardno);
  expect(['1A', '1B', '37A']).toContain(hers.roomno);
  expect(MEN).toContain(his.roomno);
  await expect(result.getByRole('listitem')).toHaveText([
    `${leela.name} (${leela.cardno}): Room ${hers.roomno}`,
    `${tricky.name} (${tricky.cardno}): Room ${his.roomno}`
  ]);
  for (const booking of [hers, his]) {
    expect(booking).toMatchObject({ nights: 2, status: 'pending' });
    expect(await money(db, booking.bookingid)).toEqual([{ amount: 1400, discount: 0, status: 'cash pending' }]);
  }
  expect(await rooms(db, dev.cardno)).toEqual([]);
  await expect(rows(page)).toHaveCount(1);
  await expect(cell(rows(page), 'Mobile No')).toHaveValue('');
  await expect.poll(async () => JSON.stringify((await sent()).email)).toContain('leela@example.invalid');
});

test('a group result says who is waitlisted and who went over 9 nights', async ({ staff, world, db }) => {
  const { asha, raj } = world.people;
  const page = await staff('roomAdmin', url('bulkRoomBooking'));
  await stayDates(page, 38, 39);
  const row = await addGuest(page, 0, asha);
  await row.getByRole('combobox').selectOption({ label: 'A.C.' });
  await bookAll(page);
  await expect(page.locator('#alert').getByRole('listitem')).toHaveText([`${asha.name} (${asha.cardno}): waitlisted`]);
  expect((await rooms(db, asha.cardno))[0]).toMatchObject({ status: 'waiting', roomtype: 'ac' });

  await stayDates(page, 1, 3);
  await addGuest(page, 0, raj);
  await bookAll(page);
  await expect(page.locator('#alert').getByRole('listitem')).toContainText(['exceeds the 9-night limit']);
});

test('the group form refuses an empty list, a repeat, a wrong number and dates the wrong way', async ({ staff, world, db }) => {
  const { asha } = world.people;
  const page = await staff('roomAdmin', url('bulkRoomBooking'));
  const before = await count(db);
  await stayDates(page, 1, 3);

  await rows(page).getByRole('button', { name: 'Remove' }).click();
  await bookAll(page);
  await said(page, 'Please add at least one guest row with a valid Mobile No.');

  await addGuest(page, 0, asha);
  await addGuest(page, 1, asha);
  await bookAll(page);
  await said(page, 'Duplicate guest detected. Each guest/card can only be added once.');

  const second = rows(page).nth(1);
  await cell(second, 'Mobile No').fill('5999999999');
  await expect(cell(second, 'Card No')).toHaveValue('');
  await cell(second, 'Mobile No').blur();
  await expect.poll(() => page.dialogs.at(-1)).toContain('Mobile No lookup failed');
  await bookAll(page);
  await said(page, 'One or more rows have lookup errors. Please verify all Mobile Numbers.');

  // A half-typed number empties the row again.
  await cell(second, 'Mobile No').fill(asha.phone.slice(0, 6));
  await cell(second, 'Mobile No').blur();
  await expect(cell(second, 'Name')).toHaveValue('');
  await second.getByRole('button', { name: 'Remove' }).click();

  await stayDates(page, 3, 3);
  await bookAll(page);
  await said(page, 'Check-out date must be after Check-in date.');
  await page.getByLabel('Check-in Date:').evaluate((box) => (box.removeAttribute('required'), (box.value = '')));
  await bookAll(page);
  await said(page, 'Please fill in both Check-in and Check-out dates.');
  expect(await count(db)).toBe(before);
});

test('one guest the server refuses means nobody in the group is booked', async ({ staff, world, db }) => {
  const { asha, hetal, dev } = world.people;
  const page = await staff('roomAdmin', url('bulkRoomBooking'));
  const before = await count(db);
  await stayDates(page, 1, 3);
  await addGuest(page, 0, asha);
  await addGuest(page, 1, hetal);
  await bookAll(page);
  await said(page, `Error booking rooms: Guest ${hetal.name} (${hetal.cardno}) already has an active booking for these dates.`);

  // Hetal also holds flat 101 later on.
  await stayDates(page, 15, 17);
  await bookAll(page);
  await said(page, `Error booking rooms: Guest ${hetal.name} (${hetal.cardno}) already has a flat booked for these dates.`);

  await block(db, 'M');
  await stayDates(page, 1, 3);
  await rows(page).nth(1).getByRole('button', { name: 'Remove' }).click();
  await addGuest(page, 1, dev);
  await bookAll(page);
  await said(page, `Error booking rooms: No room available for guest ${dev.name} (${dev.cardno})`);
  expect(await count(db)).toBe(before);
  await expect(rows(page)).toHaveCount(2);
});

test('the group form says when the server cannot be reached', async ({ staff, stack, world, db }) => {
  const { asha } = world.people;
  const page = await staff('roomAdmin', url('bulkRoomBooking'));
  const before = await count(db);
  await stack.control('POST /network', { mode: 'down', match: '/card/by-mobile' });
  await cell(rows(page), 'Mobile No').fill(asha.phone);
  await cell(rows(page), 'Mobile No').blur();
  await said(page, `Mobile No lookup failed for ${asha.phone}: network error`);

  await stack.control('POST /network', { mode: 'down', match: '/stay/bulk_book' });
  await stayDates(page, 1, 3);
  await bookAll(page);
  await said(page, 'An error occurred. Please try again.');
  expect(await count(db)).toBe(before);
});

test('pressing Submit Bookings twice books the group once', async ({ staff, stack, world, db }) => {
  const { asha } = world.people;
  const page = await staff('roomAdmin', url('bulkRoomBooking'));
  await addGuest(page, 0, asha);
  await stack.control('POST /network', { mode: 'slow', ms: 1000, match: '/stay/bulk_book' });
  await page.getByRole('button', { name: 'Submit Bookings' }).dblclick();
  await expect(page.locator('#alert')).toContainText('Successfully booked rooms for 1 guests', { timeout: 15_000 });
  expect(page.dialogs).toEqual([]);
  expect(await rooms(db, asha.cardno)).toHaveLength(1);
});

// These two pages are not on the room menu; staff open them by their address.
for (const [name, person, without, expected] of [
  ['fetchRoomBookingsByCard', 'asha', 'dev', [/20A/, /2/, /checkedout/]],
  ['fetchFlatBookingsByCard', 'vikram', 'asha', [/101/, /2/, /checkedout/]]
]) {
  test(`${name} lists the bookings of a card`, async ({ staff, world }) => {
    const page = await staff('roomAdmin', url(name));
    const lookUp = async (cardno) => {
      await page.getByLabel('Card No:').fill(cardno);
      await page.getByRole('button', { name: 'Submit' }).click();
    };
    await lookUp(world.people[person].cardno);
    const row = page.locator('#bookingsTable tbody tr');
    await expect(row).toHaveCount(1);
    for (const text of expected) await expect(row).toContainText(text);
    await lookUp(world.people[without].cardno);
    await expect(page.locator('#alert')).toHaveText('No bookings found for the given card no.');
    await expect(row).toHaveCount(0);
  });

  test(`${name} says why when the server refuses`, async ({ staff, world }) => {
    test.fail(true, 'known: a refused look-up shows a program error instead of the reason');
    const page = await staff('roomAdmin', url(name));
    await page.evaluate(() => sessionStorage.setItem('token', 'no.longer.good'));
    await page.getByLabel('Card No:').fill(world.people[person].cardno);
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.locator('#alert')).not.toBeEmpty();
    await expect(page.locator('#alert')).not.toContainText('TypeError', { timeout: 1000 });
  });

  test(`${name} says when the server cannot be reached`, async ({ staff, stack, world }) => {
    const page = await staff('roomAdmin', url(name));
    await stack.control('POST /network', { mode: 'down', match: '/stay/fetch_' });
    await page.getByLabel('Card No:').fill(world.people[person].cardno);
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.locator('#alert')).toContainText('Failed to fetch');
  });
}
