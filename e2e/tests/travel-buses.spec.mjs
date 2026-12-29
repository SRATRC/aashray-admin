// Buses: making them, changing their stops and seats, putting people on them (one by one or from a spreadsheet).
import fs from 'node:fs';
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const BUSES = '/admin/travel/travelBusManagement.html';
const DADAR = 'Dadar (Swaminarayan Temple)';
const RC = 'Research Centre';
const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);
const busRows = (page) => page.locator('#travelBusTable tbody tr');
// The row's icons come from an icon font the tests do not load, so they have no size: they are pressed directly.
const busRow = (page, name) => busRows(page).filter({ hasText: name });
const passengers = (db, bus) =>
  db('SELECT p.bookingid FROM travel_bus_passengers p JOIN travel_bus_group g ON g.id = p.bus_group_id WHERE g.bus_name = ? ORDER BY p.bookingid', [bus]).then((r) => r.map((x) => x.bookingid));
const bus = async (db, name) => (await db('SELECT * FROM travel_bus_group WHERE bus_name = ?', [name]))[0];
const stops = (db, name) =>
  db('SELECT s.stop_name, s.timing FROM travel_bus_stops s JOIN travel_bus_group g ON g.id = s.bus_group_id WHERE g.bus_name = ? ORDER BY s.stop_order', [name]);
const confirmDev = (db, world) => db("UPDATE travel_db SET status = 'confirmed' WHERE bookingid = ?", [world.bookings.devTravel]);
const addBus = async (api, world, name, extra = {}) => {
  const made = await api('POST', '/admin/travel/bus-group', {
    event_date: day(world, 1), bus_name: name, capacity: 20,
    stops: [{ stop_name: DADAR, timing: '07:00' }, { stop_name: 'Amar Mahal', timing: '07:30' }, { stop_name: RC, timing: '11:00' }], ...extra
  }, 'travelAdmin');
  expect(made.status).toBe(201);
  return made.body.data.id;
};
const addTrip = (db, world, id, who, from, extra = {}) =>
  db(
    `INSERT INTO travel_db (bookingid, cardno, date, pickup_point, drop_point, type, luggage, total_people, comments, status, leaving_post_adhyayan, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, 'Regular', 'None', 1, ?, ?, 0, 'USER', NOW(), NOW())`,
    [id, world.people[who].cardno, day(world, extra.day ?? 1), from, extra.to ?? RC, extra.comments ?? null, extra.status ?? 'confirmed']
  );

async function openBuses(staff, count = 1) {
  const page = await staff('travelAdmin', BUSES);
  await expect(busRows(page)).toHaveCount(count);
  return page;
}
async function fillBus(page, world, name, route, capacity, date = day(world, 1)) {
  await page.locator('#openCreateBusModal').click();
  await page.locator('#event_date').fill(date);
  await page.locator('#bus_name').fill(name);
  const lines = page.locator('#stopsContainer > div');
  while ((await lines.count()) < route.length) await page.getByRole('button', { name: '+ Add Stop' }).first().click();
  while ((await lines.count()) > route.length) await lines.last().getByRole('button', { name: 'X' }).click();
  for (const [i, [stop, time]] of route.entries()) {
    await lines.nth(i).locator('select').selectOption(stop);
    await lines.nth(i).locator('input[type="time"]').fill(time);
  }
  await page.locator('#capacity').fill(String(capacity));
}
const create = (page) => page.locator('#createBusForm').getByRole('button', { name: 'Create Bus' }).click();
const ROUTE = [[DADAR, '07:00'], ['Amar Mahal', '07:30'], [RC, '11:00']];

test('the list shows each bus with its route, seats and people', async ({ staff }) => {
  const page = await openBuses(staff);
  await expect(busRow(page, 'Bus 1').locator('td')).toHaveText([/1/, /\d{4}/, 'Bus 1', 'Dadar', '07:00', '40', '1', '']);
  await page.getByPlaceholder('Search...').fill('nothing like this');
  await expect(busRow(page, 'Bus 1')).toBeHidden();
});

test('staff preview who fits a new route, untick one person and create the bus with the rest', async ({ staff, db, world }) => {
  await confirmDev(db, world);
  const page = await openBuses(staff);
  await fillBus(page, world, 'Morning Bus', [[RC, '11:00'], [DADAR, '07:00']], 20);
  const lines = page.locator('#stopsContainer > div');
  await lines.first().getByRole('button', { name: '↓' }).click();
  await page.getByRole('button', { name: '+ Add Stop' }).first().click();
  await lines.last().locator('select').selectOption('Amar Mahal');
  await lines.last().locator('input').fill('07:30');
  await lines.last().getByRole('button', { name: '↑' }).click();
  await page.getByRole('button', { name: 'Preview Matching Passengers' }).click();
  const preview = page.locator('#createBusPreviewContainer');
  await expect(preview.locator('h2')).toHaveText(['3', '2', '0']);
  await expect(preview.getByRole('row', { name: /Hetal Desai/ })).toContainText('Yes');
  await expect(preview.getByRole('row', { name: /Hetal Desai/ }).getByRole('checkbox')).not.toBeChecked();
  await preview.getByRole('row', { name: /Dev Mehta/ }).getByRole('checkbox').uncheck();
  await page.getByRole('button', { name: 'Create + Assign' }).click();
  await saw(page, 'Bus created successfully');
  await expect(busRow(page, 'Morning Bus')).toContainText('20');
  expect(await stops(db, 'Morning Bus')).toEqual(ROUTE.map(([stop_name, timing]) => ({ stop_name, timing })));
  expect(await bus(db, 'Morning Bus')).toMatchObject({ pickup_point: DADAR, drop_point: RC, createdBy: 'travelAdmin' });
  expect(await passengers(db, 'Morning Bus')).toEqual([world.bookings.kishorTravel]);
  expect(await passengers(db, 'Bus 1')).toEqual([world.bookings.hetalTravel]);
});

test('a bus too small for its route offers to grow before it is made', async ({ staff, db, world }) => {
  await confirmDev(db, world);
  const page = await openBuses(staff);
  await fillBus(page, world, 'Small Bus', ROUTE, 1);
  page.answer = false;
  await create(page);
  await saw(page, /3 passengers match[\s\S]*capacity is 1/);
  expect(await bus(db, 'Small Bus')).toBeUndefined();
  await create(page);
  await saw(page, /review\/update bus name/);
  await expect(page.locator('#capacity')).toHaveValue('3');
  await create(page);
  await saw(page, 'Bus created successfully');
  expect(await passengers(db, 'Small Bus')).toEqual([world.bookings.devTravel, world.bookings.kishorTravel].sort());
});

test('a bus with the same name that day, stop times out of order or a single stop are refused', async ({ staff, db, world }) => {
  const page = await openBuses(staff);
  await fillBus(page, world, 'Bus 1', ROUTE, 20);
  await create(page);
  await saw(page, 'Bus already exists for this date');
  await page.locator('#bus_name').fill('Bus 2');
  await page.locator('#stopsContainer input[type="time"]').nth(1).fill('06:00');
  await create(page);
  await saw(page, /Timing for stop Amar Mahal must be after Dadar/);
  const lines = page.locator('#stopsContainer > div');
  await lines.last().getByRole('button', { name: 'X' }).click();
  await lines.last().getByRole('button', { name: 'X' }).click();
  await create(page);
  await saw(page, 'Minimum 2 stops required');
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Preview Matching Passengers' }).click();
  await saw(page, 'Minimum 2 stops required');
  await page.locator('#createBusModal').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#createBusModal')).toBeHidden();
  expect(await db('SELECT * FROM travel_bus_group')).toHaveLength(1);
});

test('pressing Create Bus twice makes one bus', async ({ staff, db, world }) => {
  test.fail(true, 'known: a double press on Create Bus makes two buses with the same name');
  const page = await openBuses(staff);
  await fillBus(page, world, 'Twice Bus', ROUTE, 20);
  await page.locator('#createBusForm').getByRole('button', { name: 'Create Bus' }).dblclick();
  await expect.poll(() => page.dialogs.length).toBe(2);
  expect(await db("SELECT * FROM travel_bus_group WHERE bus_name = 'Twice Bus'")).toHaveLength(1);
});

test('a bus without a seat number is refused with a plain message', async ({ staff, db, world }) => {
  test.fail(true, 'known: leaving capacity empty shows a database error instead of asking for the number');
  const page = await openBuses(staff);
  await fillBus(page, world, 'No Seats', ROUTE, '', day(world, 9));
  await create(page);
  await saw(page, /capacity|seats/i);
  expect(await bus(db, 'No Seats')).toBeUndefined();
});

test('choosing "Create Bus Only" once does not stop the next bus from taking its passengers', async ({ staff, db, world }) => {
  test.fail(true, 'known: after "Create Bus Only" every later bus is made empty until the page is reloaded');
  const page = await openBuses(staff);
  await fillBus(page, world, 'Empty Bus', ROUTE, 20, day(world, 9));
  await page.getByRole('button', { name: 'Preview Matching Passengers' }).click();
  await page.getByRole('button', { name: 'Create Bus Only' }).click();
  await saw(page, 'Bus created successfully');
  await fillBus(page, world, 'Full Bus', ROUTE, 20);
  await create(page);
  await expect(busRows(page)).toHaveCount(3);
  expect(await passengers(db, 'Full Bus')).toEqual([world.bookings.kishorTravel]);
});

async function editBus(page, name) {
  await busRow(page, name).getByTitle('Edit Bus').click();
  await expect(page.locator('#editBusModal')).toBeVisible();
  return page.locator('#editStopsContainer > div');
}

test('before changing a route staff see who joins and who drops off, and can swap them', async ({ staff, api, db, world }) => {
  await confirmDev(db, world);
  await addBus(api, world, 'Morning Bus', { stops: [{ stop_name: DADAR, timing: '07:00' }, { stop_name: RC, timing: '11:00' }] });
  const page = await openBuses(staff, 2);
  const lines = await editBus(page, 'Morning Bus');
  await lines.first().locator('select').selectOption('Amar Mahal');
  await page.getByRole('button', { name: 'Preview Route Changes' }).click();
  const preview = page.locator('#editBusPreviewContainer');
  await expect(preview.locator('h2')).toHaveText(['1', '0', '1']);
  await expect(preview.getByRole('row', { name: /Dev Mehta/ })).toContainText('No');
  await expect(preview.getByRole('row', { name: /Kishor Shah/ })).toContainText(DADAR);
  await page.getByLabel('Remove passengers').check();
  await page.getByRole('button', { name: 'Update + Assign' }).click();
  await saw(page, 'Bus updated successfully');
  expect(await passengers(db, 'Morning Bus')).toEqual([world.bookings.devTravel]);
  expect(await bus(db, 'Morning Bus')).toMatchObject({ pickup_point: 'Amar Mahal', drop_point: RC });
});

test('"Update Only" renames a bus and leaves its people alone', async ({ staff, api, db, world }) => {
  await confirmDev(db, world);
  await addBus(api, world, 'Morning Bus', { auto_assign: false });
  const page = await openBuses(staff, 2);
  await editBus(page, 'Morning Bus');
  await page.locator('#edit_bus_name').fill('Early Bus');
  await page.locator('#edit_capacity').fill('35');
  await page.locator('#edit_notes').fill('White bus');
  await page.getByRole('button', { name: '+ Add Stop' }).last().click();
  await page.locator('#editStopsContainer > div').last().getByRole('button', { name: 'X' }).click();
  await page.getByRole('button', { name: 'Preview Route Changes' }).click();
  await page.getByRole('button', { name: 'Update Only' }).click();
  await saw(page, 'Bus updated successfully');
  await expect(busRow(page, 'Early Bus')).toContainText('35');
  expect(await bus(db, 'Early Bus')).toMatchObject({ capacity: 35, notes: 'White bus' });
  expect(await passengers(db, 'Early Bus')).toEqual([]);
});

test('lowering the seats of a bus never adds more people to it', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: setting seats below the number on board puts even more people on the bus');
  await addBus(api, world, 'Morning Bus', { stops: [{ stop_name: DADAR, timing: '07:00' }, { stop_name: RC, timing: '11:00' }] });
  await addTrip(db, world, 'trip-a', 'asha', DADAR);
  await addTrip(db, world, 'trip-b', 'leela', DADAR);
  await addTrip(db, world, 'trip-c', 'dev', DADAR);
  await addTrip(db, world, 'trip-d', 'pooja', DADAR);
  await db("INSERT INTO travel_bus_passengers (id, bus_group_id, bookingid, boarded, createdAt, updatedAt) SELECT UUID(), id, 'trip-a', 0, NOW(), NOW() FROM travel_bus_group WHERE bus_name = 'Morning Bus'");
  const before = await passengers(db, 'Morning Bus');
  expect(before).toHaveLength(2);
  const page = await openBuses(staff, 2);
  await editBus(page, 'Morning Bus');
  await page.locator('#edit_capacity').fill('1');
  await page.locator('#editBusForm').getByRole('button', { name: 'Update Bus' }).click();
  await saw(page, 'Bus updated successfully');
  expect(await passengers(db, 'Morning Bus')).toEqual(before);
});

test('an edited bus still needs two stops', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: editing lets a bus keep a single stop');
  await addBus(api, world, 'Morning Bus');
  const page = await openBuses(staff, 2);
  const lines = await editBus(page, 'Morning Bus');
  await lines.last().getByRole('button', { name: 'X' }).click();
  await lines.last().getByRole('button', { name: 'X' }).click();
  await page.locator('#editBusForm').getByRole('button', { name: 'Update Bus' }).click();
  await saw(page, /./);
  expect(await stops(db, 'Morning Bus')).toHaveLength(3);
});

test('a bus cannot be renamed to another bus of the same day', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: editing lets two buses on one day share a name');
  await addBus(api, world, 'Morning Bus');
  const page = await openBuses(staff, 2);
  await editBus(page, 'Morning Bus');
  await page.locator('#edit_bus_name').fill('Bus 1');
  await page.locator('#editBusForm').getByRole('button', { name: 'Update Bus' }).click();
  await saw(page, /./);
  expect(await db("SELECT * FROM travel_bus_group WHERE bus_name = 'Bus 1'")).toHaveLength(1);
});

test('a lost connection on create, edit, preview, export and delete shows an error', async ({ staff, stack, db, world }) => {
  const page = await openBuses(staff);
  await editBus(page, 'Bus 1');
  await stack.control('POST /network', { mode: 'down', match: '/travel/bus-group' });
  const failsWith = async (press) => {
    page.dialogs.length = 0;
    await press();
    await saw(page, /fetch/i);
  };
  await failsWith(() => page.getByRole('button', { name: 'Preview Route Changes' }).click());
  await failsWith(() => page.locator('#editBusForm').getByRole('button', { name: 'Update Bus' }).click());
  await page.locator('#cancelEditBus').click();
  await failsWith(() => busRow(page, 'Bus 1').getByTitle('Export Passengers').dispatchEvent('click'));
  await failsWith(() => busRow(page, 'Bus 1').getByTitle('Delete Bus').dispatchEvent('click'));
  await fillBus(page, world, 'Bus 2', ROUTE, 20);
  await failsWith(() => page.getByRole('button', { name: 'Preview Matching Passengers' }).click());
  await failsWith(() => create(page));
  await failsWith(() => page.reload());
  expect(await db('SELECT bus_name FROM travel_bus_group')).toEqual([{ bus_name: 'Bus 1' }]);
});

test('the passenger sheet of a bus lists phone, stops, boarding and who the coordinator is', async ({ staff, db, world }) => {
  await db('UPDATE travel_bus_passengers SET boarded = 1');
  const page = await openBuses(staff);
  const [download] = await Promise.all([page.waitForEvent('download'), busRow(page, 'Bus 1').getByTitle('Export Passengers').dispatchEvent('click')]);
  expect(download.suggestedFilename()).toBe('Bus 1_passengers.xlsx');
  expect(XLSX.utils.sheet_to_json(XLSX.read(fs.readFileSync(await download.path())).Sheets.Passengers)).toEqual([
    { Name: 'Hetal Desai', Mobile: Number(world.people.hetal.phone), Pickup: DADAR, Drop: RC, Status: 'confirmed', Luggage: '1 Suitcase', Boarded: 'Yes', Coordinator: 'Yes' }
  ].map((r) => expect.objectContaining({ ...r, Mobile: expect.anything() })));
});

test('a bus whose name has an apostrophe can still be downloaded and deleted', async ({ staff, api, world }) => {
  test.fail(true, 'known: a bus name with an apostrophe breaks its download button');
  await addBus(api, world, "Driver's Bus");
  const page = await openBuses(staff, 2);
  const download = page.waitForEvent('download', { timeout: 2000 });
  await busRow(page, "Driver's Bus").getByTitle('Export Passengers').dispatchEvent('click');
  await download;
});

test('deleting a bus asks first and leaves the bookings as they were', async ({ staff, db, world }) => {
  const page = await openBuses(staff);
  page.answer = false;
  await busRow(page, 'Bus 1').getByTitle('Delete Bus').dispatchEvent('click');
  await saw(page, 'Delete this bus?');
  expect(await db('SELECT * FROM travel_bus_group')).toHaveLength(1);
  await busRow(page, 'Bus 1').getByTitle('Delete Bus').dispatchEvent('click');
  await saw(page, 'Bus deleted successfully');
  await expect(busRows(page)).toHaveCount(0);
  for (const table of ['travel_bus_group', 'travel_bus_stops', 'travel_bus_passengers']) expect(await db(`SELECT * FROM ${table}`)).toEqual([]);
  expect((await db('SELECT status FROM travel_db WHERE bookingid = ?', [world.bookings.hetalTravel]))[0].status).toBe('confirmed');
});

// ---- One bus ----

async function openBus(staff, name = 'Bus 1', count = 1) {
  const page = await openBuses(staff, count);
  await busRow(page, name).getByTitle('View Details').dispatchEvent('click');
  await expect(page.getByRole('heading', { name })).toBeVisible();
  return page;
}
const onBoard = (page) => page.locator('#busPassengerTable tbody tr');
const free = (page) => page.locator('#availablePassengerTable tbody tr');
async function openAssign(page) {
  await page.getByRole('button', { name: 'Assign Passengers' }).click();
  await expect(page.locator('#assignPassengerModal')).toBeVisible();
}
const assign = (page) => page.getByRole('button', { name: 'Assign Selected' }).click();

test('a bus page shows its route and people, and takes more from the same direction', async ({ staff, api, db, world }) => {
  await confirmDev(db, world);
  await addTrip(db, world, 'trip-back', 'asha', RC, { to: DADAR });
  await addTrip(db, world, 'trip-airoli', 'leela', 'Airoli');
  await addBus(api, world, 'Morning Bus', { auto_assign: false });
  const page = await openBus(staff, 'Morning Bus', 2);
  await expect(page.locator('#busInfoSection')).toContainText('Amar Mahal');
  await expect(onBoard(page)).toHaveText(['No passengers available']);
  await openAssign(page);
  await expect(free(page)).toHaveCount(2);
  await assign(page);
  await saw(page, 'Please select passengers');
  await page.getByLabel('Show Other Route Bookings').check();
  await expect(free(page)).toHaveCount(3);
  await expect(free(page).filter({ hasText: 'Leela Shah' })).toContainText('Other Route');
  await page.getByLabel('Show This Route Bookings').uncheck();
  await expect(free(page)).toHaveCount(1);
  await page.getByLabel('Show This Route Bookings').check();
  await free(page).filter({ hasText: 'Kishor Shah' }).getByRole('checkbox').check();
  await assign(page);
  await saw(page, 'Passengers assigned successfully');
  await expect(onBoard(page)).toHaveCount(1);
  await expect(onBoard(page)).toContainText('Kishor Shah');
  expect(await passengers(db, 'Morning Bus')).toEqual([world.bookings.kishorTravel]);
});

test('adding more people than seats asks before making the bus bigger', async ({ staff, db, world }) => {
  await confirmDev(db, world);
  await db('UPDATE travel_bus_group SET capacity = 1');
  await db("UPDATE travel_bus_group SET pickup_point = ?, drop_point = ?", [DADAR, RC]);
  const page = await openBus(staff);
  await openAssign(page);
  await page.getByLabel('Show Other Route Bookings').check();
  await free(page).filter({ hasText: 'Kishor Shah' }).getByRole('checkbox').check();
  page.answer = false;
  await assign(page);
  await saw(page, /capacity is 1\.[\s\S]*become 2/);
  expect(await passengers(db, 'Bus 1')).toHaveLength(1);
  page.on('dialog', (d) => /increase capacity/.test(d.message()) && (page.answer = '2'));
  await assign(page);
  await saw(page, 'Passengers assigned successfully');
  await expect(page.locator('#busInfoSection')).toContainText(/Capacity\s+2\s+Passengers\s+2/);
  expect((await bus(db, 'Bus 1')).capacity).toBe(2);
});

test('someone another staff member has just seated cannot be seated twice', async ({ staff, api, db, world }) => {
  const id = await addBus(api, world, 'Morning Bus', { auto_assign: false });
  const page = await openBus(staff, 'Morning Bus', 2);
  await openAssign(page);
  await free(page).filter({ hasText: 'Kishor Shah' }).getByRole('checkbox').check();
  const other = await api('POST', '/admin/travel/bus-group', {
    event_date: day(world, 1), bus_name: 'Other Bus', capacity: 5, stops: [{ stop_name: DADAR, timing: '07:00' }, { stop_name: RC, timing: '11:00' }]
  }, 'travelAdmin');
  expect(other.status).toBe(201);
  await assign(page);
  await saw(page, /already assigned/);
  expect(await db('SELECT * FROM travel_bus_passengers WHERE bus_group_id = ?', [id])).toEqual([]);
});

test('staff name a new coordinator and take people off the bus', async ({ staff, api, db, world }) => {
  await addBus(api, world, 'Morning Bus', { stops: [{ stop_name: DADAR, timing: '07:00' }, { stop_name: RC, timing: '11:00' }] });
  await addTrip(db, world, 'trip-a', 'asha', DADAR);
  await db("INSERT INTO travel_bus_passengers (id, bus_group_id, bookingid, boarded, createdAt, updatedAt) SELECT UUID(), id, 'trip-a', 0, NOW(), NOW() FROM travel_bus_group WHERE bus_name = 'Morning Bus'");
  const page = await openBus(staff, 'Morning Bus', 2);
  await onBoard(page).filter({ hasText: 'Asha Mehta' }).getByRole('button', { name: 'Set Coordinator' }).click();
  await saw(page, 'Coordinator assigned successfully');
  await expect(onBoard(page).filter({ hasText: 'Asha Mehta' })).toContainText('Coordinator');
  expect((await bus(db, 'Morning Bus')).coordinator_bookingid).toBe('trip-a');
  await page.getByPlaceholder('Search...').fill('asha');
  await expect(onBoard(page).filter({ hasText: 'Kishor Shah' })).toBeHidden();
  const asha = onBoard(page).filter({ hasText: 'Asha Mehta' });
  page.answer = false;
  await asha.getByRole('button', { name: 'Remove' }).click();
  await saw(page, 'Remove passenger from this bus?');
  expect(await passengers(db, 'Morning Bus')).toHaveLength(2);
  await asha.getByRole('button', { name: 'Remove' }).click();
  await saw(page, 'Passenger removed successfully');
  await expect(onBoard(page)).toHaveCount(1);
  expect(await passengers(db, 'Morning Bus')).toEqual([world.bookings.kishorTravel]);
  expect((await bus(db, 'Morning Bus')).coordinator_bookingid).toBeNull();
});

test('a lost connection on a bus page shows an error', async ({ staff, stack, db }) => {
  await db('UPDATE travel_bus_group SET coordinator_bookingid = NULL');
  const page = await openBus(staff);
  await stack.control('POST /network', { mode: 'down', match: '/travel/(bus-group|available)' });
  for (const press of [
    () => page.getByRole('button', { name: 'Set Coordinator' }).click(),
    () => page.getByRole('button', { name: 'Remove' }).click(),
    () => page.getByRole('button', { name: 'Assign Passengers' }).click(),
    () => page.reload()
  ]) {
    page.dialogs.length = 0;
    await press();
    await expect.poll(() => page.dialogs.join(' ')).toMatch(/fetch/i);
  }
  expect(await db('SELECT * FROM travel_bus_passengers')).toHaveLength(1);
});

const workbook = (sheets) => {
  const book = XLSX.utils.book_new();
  for (const [name, lines] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(lines), name);
  return { name: 'buses.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
};

test('staff fill one bus from a spreadsheet', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: the bus page has no button to upload a passenger spreadsheet');
  await addBus(api, world, 'Morning Bus', { auto_assign: false });
  const page = await openBus(staff, 'Morning Bus', 2);
  const chooser = page.waitForEvent('filechooser', { timeout: 2000 });
  await page.getByRole('button', { name: /upload/i }).click({ timeout: 2000 });
  await (await chooser).setFiles(workbook({ Passengers: [{ 'Booking Id': world.bookings.kishorTravel, 'Coordinator?': 'Yes' }] }));
  await page.getByRole('button', { name: 'Confirm Import' }).click();
  await saw(page, /1 passengers assigned/);
  expect(await passengers(db, 'Morning Bus')).toEqual([world.bookings.kishorTravel]);
});

// ---- Many buses from one spreadsheet ----

const sheetFor = (world, name, people, { route = ROUTE, capacity = 20, date = day(world, 1) } = {}) => ({
  Busses: route.map(([stop, time], i) => ({ 'Bus Name': name, 'Event Date': date, Capacity: capacity, 'Stop Order': i + 1, 'Stop Name': stop, Timing: time })),
  Assignments: people.map((id) => ({ 'Bus Name': name, 'Booking Id': id }))
});
const review = (page) => page.locator('#bulkMasterPreviewContainer');
async function upload(page, sheets) {
  await page.locator('#bulkMasterUploadInput').setInputFiles([]);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Bulk Master Upload' }).click();
  await (await chooser).setFiles(workbook(sheets));
}

test('a spreadsheet creates buses with their passengers, after a review of who fits', async ({ staff, db, world }) => {
  const b = world.bookings;
  await confirmDev(db, world);
  const page = await openBuses(staff);
  await upload(page, sheetFor(world, 'Sheet Bus', [b.kishorTravel, b.devTravel, b.hetalTravel, b.bhavinTravel, 'no-such-booking'], { capacity: 1 }));
  await expect(review(page)).toContainText(/1 Valid\s+⚠️ 1 Overflow\s+❌ 2 Invalid\s+🔁 1 Assigned/);
  await review(page).getByRole('button', { name: 'View Details' }).click();
  const details = page.locator('#bulkDetailsContent');
  await expect(details.getByRole('row', { name: /no-such-booking/ })).toContainText('Booking not found');
  await expect(details.getByRole('row', { name: /Bhavin Mody/ })).toContainText('Route mismatch');
  await page.locator('#closeBulkDetailsModal').click();
  await page.getByRole('button', { name: 'Create All Buses' }).click();
  await saw(page, '1 buses created, 1 passengers assigned, 0 duplicate buses skipped');
  await expect(busRows(page)).toHaveCount(2);
  expect(await passengers(db, 'Sheet Bus')).toHaveLength(1);
  expect(await stops(db, 'Sheet Bus')).toEqual(ROUTE.map(([stop_name, timing]) => ({ stop_name, timing })));
});

test('a bus that already exists is skipped unless staff choose to update it', async ({ staff, db, world }) => {
  const page = await openBuses(staff);
  const sheets = sheetFor(world, 'Bus 1', [world.bookings.kishorTravel], { capacity: 30 });
  await upload(page, sheets);
  await expect(review(page)).toContainText('Bus already exists');
  const go = page.getByRole('button', { name: 'Create All Buses' });
  await expect(go).toBeDisabled();
  await page.locator('#ignoreDuplicateBuses').check();
  await go.click();
  await saw(page, '0 buses created, 0 passengers assigned, 1 duplicate buses skipped');
  expect((await bus(db, 'Bus 1')).capacity).toBe(40);

  await upload(page, sheets);
  await expect(review(page)).toContainText('Bus already exists');
  await page.locator('#ignoreDuplicateBuses').uncheck();
  await page.locator('#ignoreDuplicateBuses').check();
  await page.locator('#updateExistingBuses').check();
  page.dialogs.length = 0;
  await go.click();
  await saw(page, '0 buses created, 1 passengers assigned');
  expect(await bus(db, 'Bus 1')).toMatchObject({ capacity: 30, coordinator_bookingid: null });
  expect(await stops(db, 'Bus 1')).toHaveLength(3);
});

test('a second upload of existing buses starts with a clean "ignore" box', async ({ staff, world }) => {
  test.fail(true, 'known: on a second upload the "ignore duplicates" box is still ticked while the import button stays greyed out');
  const page = await openBuses(staff);
  const sheets = sheetFor(world, 'Bus 1', []);
  await upload(page, sheets);
  await page.locator('#ignoreDuplicateBuses').check();
  await page.locator('#closeBulkMasterPreviewModal').click();
  await upload(page, sheets);
  await expect(review(page)).toContainText('Bus already exists');
  await expect(page.locator('#ignoreDuplicateBuses')).not.toBeChecked({ timeout: 2000 });
});

test('a sheet with times out of order, a missing time or an unknown stop creates nothing', async ({ staff, db, world }) => {
  const page = await openBuses(staff);
  const tries = [
    [[[DADAR, '09:00'], [RC, '08:00']], /Timing sequence invalid in Bad Bus/],
    [[[DADAR, ''], [RC, '08:00']], /Missing timing in Bad Bus/],
    [[['Thane', '07:00'], [RC, '08:00']], /Invalid stop\(s\): Thane/]
  ];
  for (const [route, message] of tries) {
    page.dialogs.length = 0;
    await upload(page, sheetFor(world, 'Bad Bus', [], { route }));
    await expect(review(page)).toContainText('Bad Bus');
    await page.getByRole('button', { name: 'Create All Buses' }).click();
    await saw(page, message);
    await page.locator('#closeBulkMasterPreviewModal').click();
  }
  await expect(page.locator('#bulkMasterPreviewModal')).toBeHidden();
  await upload(page, sheetFor(world, 'Bad Bus', [], { route: [[DADAR, '07:00'], [DADAR, '08:00']] }));
  await expect(review(page)).toContainText('Duplicate stops found');
  expect(await db('SELECT * FROM travel_bus_group')).toHaveLength(1);
});

test('a bus the review marks as broken is not created', async ({ staff, db, world }) => {
  test.fail(true, 'known: a bus flagged "Research Centre missing in route" is created anyway');
  const page = await openBuses(staff);
  await upload(page, sheetFor(world, 'Lost Bus', [], { route: [[DADAR, '07:00'], ['Airoli', '08:00']] }));
  await expect(review(page)).toContainText('Research Centre missing in route');
  await page.getByRole('button', { name: 'Create All Buses' }).click();
  await saw(page, /./);
  expect(await bus(db, 'Lost Bus')).toBeUndefined();
});

test('a spreadsheet cannot seat a cancelled booking', async ({ staff, db, world }) => {
  test.fail(true, 'known: the many-buses upload puts cancelled bookings on a bus');
  await db("UPDATE travel_db SET status = 'cancelled' WHERE bookingid = ?", [world.bookings.kishorTravel]);
  const page = await openBuses(staff);
  await upload(page, sheetFor(world, 'Sheet Bus', [world.bookings.kishorTravel]));
  await page.getByRole('button', { name: 'Create All Buses' }).click();
  await saw(page, /created/);
  expect(await passengers(db, 'Sheet Bus')).toEqual([]);
});

test('the wrong spreadsheet is answered with a message', async ({ staff, world }) => {
  test.fail(true, 'known: a file without the expected sheets does nothing and says nothing');
  const page = await openBuses(staff);
  await upload(page, { Sheet1: [{ a: 1 }] });
  await expect.poll(() => page.dialogs.join(' '), { timeout: 2000 }).toMatch(/sheets/i);
});

test('the sample spreadsheet downloads', async ({ staff }) => {
  test.fail(true, 'known: "Download Sample Excel" leads to a missing page');
  const page = await openBuses(staff);
  const download = page.waitForEvent('download', { timeout: 2000 });
  await page.getByRole('button', { name: 'Download Sample Excel' }).click();
  await download;
});
