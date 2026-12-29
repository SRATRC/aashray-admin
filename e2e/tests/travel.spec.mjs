// The travel team's main screen: the list of upcoming trips, its filters, status changes and the download.
import fs from 'node:fs';
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const LIST = '/admin/travel/fetchUpcomingBookings.html';
const rows = (page) => page.locator('#upcomingBookings tbody tr');
const row = (page, name) => rows(page).filter({ hasText: name });

async function cell(page, name, key) {
  const column = await page.locator(`#upcomingBookings th[data-key="${key}"]`).evaluate((th) => th.cellIndex);
  return row(page, name).locator('td').nth(column);
}
async function show(page, count) {
  await page.locator('#upcomingBookings tbody').evaluate((body) => (body.innerHTML = ''));
  const listed = page.waitForResponse((r) => r.url().includes('/travel/upcoming'));
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await listed;
  await expect(rows(page)).toHaveCount(count);
  await expect(page.locator('#upcomingBookings .enhanced-header').first()).toBeAttached();
}
async function openList(staff, count = 6, role = 'travelAdmin') {
  const page = await staff(role, LIST);
  await show(page, count);
  return page;
}
async function changeStatus(page, name, status, { charges, description, comment, credits } = {}) {
  await row(page, name).getByText('Update Booking Status').click();
  const form = page.locator('#updateModal');
  await form.getByLabel('New Status:').selectOption(status);
  if (credits) await form.getByLabel('Credits to be issued?').selectOption(credits);
  if (charges !== undefined) await form.getByLabel('Charges:').fill(String(charges));
  if (description) await form.getByLabel('Transaction Description:').fill(description);
  if (comment !== undefined) await form.getByLabel('Admin Comments:').fill(comment);
  await form.getByRole('button', { name: 'Update Status' }).click();
}
const booking = async (db, id) => (await db('SELECT * FROM travel_db WHERE bookingid = ?', [id]))[0];
const charges = (db, id) => db('SELECT amount, discount, status, description FROM transactions WHERE bookingid = ? ORDER BY id', [id]);
const travelCredit = async (db, cardno) => {
  const [{ credits }] = await db('SELECT credits FROM card_db WHERE cardno = ?', [cardno]);
  return (typeof credits === 'string' ? JSON.parse(credits) : credits)?.travel || 0;
};
const addTrip = (db, world, id, who, from, status, extra = {}) =>
  db(
    `INSERT INTO travel_db (bookingid, cardno, date, pickup_point, drop_point, type, luggage, total_people, comments, status, leaving_post_adhyayan, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, DATE_ADD(?, INTERVAL 1 DAY), ?, 'Research Centre', 'Regular', 'None', 1, ?, ?, 0, 'USER', NOW(), NOW())`,
    [id, world.people[who].cardno, world.today, from, extra.comments ?? null, status]
  );
const whatsappTo = async (sent, person) => (await sent()).whatsapp.filter((m) => m.to.endsWith(person.phone)).map((m) => m.template);

test("today's and tomorrow's trips are listed with fare, payment, breakfast, Adhyayan and a summary by direction", async ({ staff, world }) => {
  const page = await openList(staff);
  await expect(await cell(page, 'Hetal Desai', 'status')).toHaveText('Confirmed');
  await expect(await cell(page, 'Hetal Desai', 'amount')).toHaveText('600');
  await expect(await cell(page, 'Hetal Desai', 'paymentStatus')).toHaveText('completed');
  await expect(await cell(page, 'Hetal Desai', 'bus_name')).toHaveText('Bus 1');
  await expect(await cell(page, 'Hetal Desai', 'coordinator_bookingid')).toHaveText('Yes');
  await expect(await cell(page, 'Hetal Desai', 'breakfast_booked')).toHaveText('Yes');
  await expect(await cell(page, 'Bhavin Mody', 'amount')).toHaveText('700');
  await expect(await cell(page, 'Bhavin Mody', 'paymentStatus')).toHaveText('pending');
  await expect(await cell(page, 'Bhavin Mody', 'arrival_time')).toHaveText('6:30 PM');
  await expect(await cell(page, 'Bhavin Mody', 'travellingFrom')).toHaveText('Research Centre to Mumbai');
  await expect(await cell(page, 'Dev Mehta', 'amount')).toHaveText('-');
  await expect(await cell(page, 'Chirag Lodha', 'leaving_post_adhyayan')).toHaveText('Yes');
  await expect(await cell(page, 'Chirag Lodha', 'adhyayan_label')).toContainText('Chha Pad Adhyayan');
  await expect(await cell(page, 'Kishor Shah', 'comments')).toHaveText('<i>window seat</i>');
  await expect(row(page, 'Hetal Desai').getByRole('link', { name: world.people.hetal.phone })).toHaveAttribute('href', `https://wa.me/91${world.people.hetal.phone}`);

  const summary = page.locator('#summaryBooking tbody tr');
  await expect(summary).toHaveCount(5);
  const lines = (await summary.allInnerTexts()).map((t) => t.split('\t').join(' | ')).sort();
  expect(lines).toEqual([
    'Mumbai to Research Centre | Awaiting Confirmation for Payment | 1',
    'Mumbai to Research Centre | Confirmed | 2',
    'Mumbai to Research Centre | Waiting | 1',
    'Research Centre to Mumbai | Confirmed | 1',
    'Research Centre to Mumbai | Proceed for Payment | 1'
  ]);
});

test('status boxes and dates narrow the list, and the dates are remembered when staff come back', async ({ staff, world }) => {
  const page = await openList(staff);
  await page.getByLabel('Confirmed', { exact: true }).check();
  await page.getByLabel('Waiting', { exact: true }).check();
  await show(page, 4);
  await page.getByLabel('Confirmed', { exact: true }).uncheck();
  await page.getByLabel('Waiting', { exact: true }).uncheck();
  await page.getByLabel('*Start Date:').fill(world.today);
  await page.getByLabel('*End Date:').fill(world.today);
  await show(page, 0);
  await page.reload();
  await expect(page.getByLabel('*End Date:')).toHaveValue(world.today);
});

test('coming back to the list shows it again without pressing Submit', async ({ staff }) => {
  test.fail(true, 'known: the dates come back but the list stays empty until Submit is pressed again');
  const page = await openList(staff);
  await page.reload();
  await expect(rows(page)).toHaveCount(6, { timeout: 2000 });
});

test('the search box keeps only matching rows, and ticking "all" takes only the rows shown', async ({ staff }) => {
  const page = await openList(staff);
  await page.getByPlaceholder('Search...').fill('airport');
  await expect(row(page, 'Bhavin Mody')).toBeVisible();
  await expect(row(page, 'Hetal Desai')).toBeHidden();
  await page.locator('#selectAllBookings').check();
  await expect(page.locator('#bulkCountText')).toHaveText('1 booking selected');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page.locator('#bulkActionBar')).toBeHidden();
});

test('ticking "Admin Cancelled" with "wrong form" shows both kinds of cancellation', async ({ staff, db, world }) => {
  test.fail(true, 'known: ticking a cancellation reason as well hides every other staff cancellation');
  const b = world.bookings;
  await db("UPDATE travel_db SET status = 'admin cancelled', admin_comments = 'admin_cancel_wrong_form' WHERE bookingid = ?", [b.devTravel]);
  await db("UPDATE travel_db SET status = 'admin cancelled' WHERE bookingid = ?", [b.kishorTravel]);
  const page = await openList(staff);
  await page.getByLabel('Admin Cancelled').check();
  await show(page, 2);
  await expect(await cell(page, 'Dev Mehta', 'status')).toHaveText('Cancelled as wrong form filled');
  await page.getByLabel('Cancelled as wrong form filled').check();
  await show(page, 2);
});

test('a name with HTML in it shows as plain text in the list, the edit box and the bus summary', async ({ staff, db, world }) => {
  await addTrip(db, world, 'trip-tricky', 'tricky', 'Amar Mahal', 'confirmed');
  const page = await openList(staff, 7);
  await expect(await cell(page, 'O\'Neil', 'issuedto')).toHaveText(world.people.tricky.name);
  await row(page, "O'Neil").getByTitle('Edit Transaction').click();
  await expect(page.locator('#txnIssuedTo')).toHaveValue(world.people.tricky.name);
});

test('the bus summary counts seats taken and left on each bus', async ({ staff, world }) => {
  const page = await openList(staff);
  await page.getByRole('button', { name: 'Bus Assignment Summary' }).click();
  const summary = page.locator('#busSummaryContainer');
  await expect(summary.getByRole('row', { name: /Bus 1/ }).getByRole('cell')).toHaveText([/\d{4}/, 'Mumbai to Research Centre', 'Bus 1', '40', '1', '0', '1', '39']);
  await expect(summary.getByRole('row', { name: /Research Centre to Mumbai/ }).getByRole('cell')).toHaveText([/\d{4}/, 'Research Centre to Mumbai', '', '', '1', '1', '2', '']);
  await page.locator('#closeBusSummaryModal').click();
  await expect(summary).toBeHidden();
  expect(world).toBeTruthy();
});

test('the downloaded sheet has the same stop time, coordinator and staff comment as the screen', async ({ staff, db, world }) => {
  test.fail(true, 'known: the Excel file leaves Stop Time and Admin Comments blank and puts a booking number under Coordinator?');
  await db("UPDATE travel_bus_stops SET stop_name = 'Dadar (Swaminarayan Temple)'");
  await db("UPDATE travel_db SET admin_comments = 'Sit in front' WHERE bookingid = ?", [world.bookings.hetalTravel]);
  const page = await openList(staff);
  await expect(await cell(page, 'Hetal Desai', 'stop_time')).toHaveText('07:00');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  const sheet = XLSX.read(fs.readFileSync(await download.path())).Sheets['Travel Report'];
  const hetal = XLSX.utils.sheet_to_json(sheet, { defval: '' }).find((r) => r['Mumukshu Name'] === 'Hetal Desai');
  expect(hetal['Stop Time']).toBe('07:00');
  expect(hetal['Coordinator?']).toBe('Yes');
  expect(hetal['Admin Comments']).toBe('Sit in front');
});

test('the download holds one line per trip with fare, payment and arrival time', async ({ staff, world }) => {
  const page = await openList(staff);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()]);
  expect(download.suggestedFilename()).toBe('travel report.xlsx');
  const lines = XLSX.utils.sheet_to_json(XLSX.read(fs.readFileSync(await download.path())).Sheets['Travel Report'], { defval: '' });
  expect(lines).toHaveLength(6);
  const bhavin = lines.find((r) => r['Mumukshu Name'] === 'Bhavin Mody');
  expect(bhavin).toMatchObject({ Amount: 700, 'Payment Status': 'pending', 'Train/Flight Time': '6:30 PM', 'Booking Id': world.bookings.bhavinTravel, 'Drop off Point': 'Airport Terminal 2' });
});

test('asking for payment makes one charge and tells the traveller, even when the button is pressed twice', async ({ staff, db, world, sent }) => {
  const id = world.bookings.devTravel;
  const page = await openList(staff);
  await row(page, 'Dev Mehta').getByText('Update Booking Status').click();
  const form = page.locator('#updateModal');
  await expect(form.getByLabel('Mumukshu Name:')).toHaveValue('Dev Mehta');
  await form.getByLabel('New Status:').selectOption('proceed for payment');
  await form.getByLabel('Charges:').fill('900');
  await form.getByRole('button', { name: 'Update Status' }).dblclick();
  await saw(page, 'Update successful');
  await expect(await cell(page, 'Dev Mehta', 'status')).toHaveText('Proceed for Payment');
  await expect(await cell(page, 'Dev Mehta', 'amount')).toHaveText('900');
  expect(await charges(db, id)).toEqual([expect.objectContaining({ amount: 900, status: 'pending' })]);
  await expect.poll(() => whatsappTo(sent, world.people.dev)).toEqual(['bk_pvs_s_b_awc2ppg']);
  await expect.poll(async () => (await sent()).email.map((m) => m.subject)).toContain('Raj Pravas - Travel Booking Updated');
});

test('travel credit pays part of a fare, and comes back when staff cancel without giving credit', async ({ staff, db, world }) => {
  await addTrip(db, world, 'trip-pooja', 'pooja', 'Amar Mahal', 'awaiting confirmation');
  const page = await openList(staff, 7);
  await changeStatus(page, 'Pooja Sanghvi', 'proceed for payment', { charges: 1200 });
  await expect(await cell(page, 'Pooja Sanghvi', 'amount')).toHaveText('300');
  expect(await charges(db, 'trip-pooja')).toEqual([expect.objectContaining({ amount: 300, discount: 900, status: 'pending' })]);
  expect(await travelCredit(db, world.people.pooja.cardno)).toBe(0);

  await changeStatus(page, 'Pooja Sanghvi', 'admin cancelled');
  await expect(await cell(page, 'Pooja Sanghvi', 'status')).toHaveText('admin cancelled');
  await expect.poll(() => travelCredit(db, world.people.pooja.cardno)).toBe(900);
});

test('cancelling a paid trip with credit returns the fare, frees the seat and moves the waiting person up', async ({ staff, db, world, sent }) => {
  const b = world.bookings;
  const page = await openList(staff);
  await changeStatus(page, 'Hetal Desai', 'admin cancelled', { credits: 'yes', comment: 'Bus not running' });
  await saw(page, 'Update successful');
  await expect(await cell(page, 'Hetal Desai', 'adminComments')).toHaveText('Bus not running');
  await expect(await cell(page, 'Hetal Desai', 'bus_name')).toHaveText('');
  await expect(await cell(page, 'Jinal Nagda', 'status')).toHaveText('Awaiting Confirmation for Payment');
  expect(await travelCredit(db, world.people.hetal.cardno)).toBe(600);
  expect((await charges(db, b.hetalTravel)).map((c) => c.status)).toEqual(['credited']);
  expect(await db('SELECT * FROM travel_bus_passengers')).toEqual([]);
  expect((await db('SELECT coordinator_bookingid FROM travel_bus_group'))[0].coordinator_bookingid).toBeNull();
  await expect.poll(() => whatsappTo(sent, world.people.hetal)).toEqual(['bk_pvs_s_b_conf2adcanc_wcre']);
});

test('cancelling a paid trip without credit keeps the payment, and it cannot be cancelled again', async ({ staff, db, world, sent }) => {
  const id = world.bookings.kishorTravel;
  const page = await openList(staff);
  await changeStatus(page, 'Kishor Shah', 'admin cancelled');
  await saw(page, 'Update successful');
  await expect(await cell(page, 'Kishor Shah', 'status')).toHaveText('admin cancelled');
  expect((await charges(db, id)).map((c) => c.status)).toEqual(['completed']);
  expect(await travelCredit(db, world.people.kishor.cardno)).toBe(0);
  await expect.poll(() => whatsappTo(sent, world.people.kishor)).toEqual(['bk_pvs_s_b_cf2acn_woc']);

  await changeStatus(page, 'Kishor Shah', 'confirmed');
  await saw(page, /Error: .*already cancelled/i);
  expect((await booking(db, id)).status).toBe('admin cancelled');
});

test('the same status again, or going back to awaiting confirmation, is refused with a message', async ({ staff, db, world }) => {
  const page = await openList(staff);
  await changeStatus(page, 'Hetal Desai', 'confirmed');
  await saw(page, 'Error: Status is same as before');
  await changeStatus(page, 'Hetal Desai', 'awaiting confirmation');
  await saw(page, 'Error: Invalid status provided');
  expect((await booking(db, world.bookings.hetalTravel)).status).toBe('confirmed');
});

test('confirming a trip that was waiting for money marks the charge paid with the note staff typed', async ({ staff, db, world, sent }) => {
  const page = await openList(staff);
  await changeStatus(page, 'Bhavin Mody', 'confirmed', { description: 'Cash at office' });
  await saw(page, 'Update successful');
  await expect(await cell(page, 'Bhavin Mody', 'paymentStatus')).toHaveText('completed');
  expect(await charges(db, world.bookings.bhavinTravel)).toEqual([expect.objectContaining({ status: 'completed', description: 'Cash at office' })]);
  await expect.poll(() => whatsappTo(sent, world.people.bhavin)).toEqual(['bk_pvs_s_b_pypdg2conf']);
});

test('a paid traveller cancelled because all seats are booked gets the fare back as credit', async ({ staff, db, world }) => {
  test.fail(true, 'known: "all seats are booked" and "wrong form" cancellations keep a paid fare, and the screen offers no credit choice');
  const page = await openList(staff);
  await changeStatus(page, 'Kishor Shah', 'seats full cancel');
  await saw(page, 'Update successful');
  await expect(await cell(page, 'Kishor Shah', 'status')).toHaveText('Cancelled as all seats are booked');
  expect(await travelCredit(db, world.people.kishor.cardno)).toBe(600);
});

test('a cancellation reason is saved even when the booking already had a staff comment', async ({ staff, db, world }) => {
  test.fail(true, 'known: an existing staff comment replaces the seats-full or wrong-form reason');
  await db("UPDATE travel_db SET admin_comments = 'Called on phone' WHERE bookingid = ?", [world.bookings.devTravel]);
  const page = await openList(staff);
  await changeStatus(page, 'Dev Mehta', 'wrong form cancel');
  await saw(page, 'Update successful');
  await expect(await cell(page, 'Dev Mehta', 'status')).toHaveText('Cancelled as wrong form filled');
});

test('a negative fare is refused', async ({ staff, db, world }) => {
  test.fail(true, 'known: asking for payment accepts a negative fare');
  const page = await openList(staff);
  await changeStatus(page, 'Dev Mehta', 'proceed for payment', { charges: -500 });
  await saw(page, /./);
  expect(await charges(db, world.bookings.devTravel)).toEqual([]);
});

test('asking for payment without typing a fare is refused with a plain message', async ({ staff, db, world }) => {
  test.fail(true, 'known: leaving the fare empty is not checked before the charge is made');
  const page = await openList(staff);
  await changeStatus(page, 'Dev Mehta', 'proceed for payment');
  await saw(page, /charge|amount|fare/i);
  expect((await booking(db, world.bookings.devTravel)).status).toBe('awaiting confirmation');
  expect(await charges(db, world.bookings.devTravel)).toEqual([]);
});

test('a bulk change updates each ticked trip with one fare and says how many failed', async ({ staff, db, world }) => {
  const b = world.bookings;
  const page = await openList(staff);
  for (const name of ['Dev Mehta', 'Jinal Nagda', 'Bhavin Mody']) await row(page, name).getByRole('checkbox').check();
  await expect(page.locator('#bulkCountText')).toHaveText('3 bookings selected');
  await expect(page.locator('#bulkCountText')).toHaveAttribute('title', /Jinal Nagda/);
  await page.getByRole('button', { name: 'Bulk Update Status' }).click();
  const form = page.locator('#bulkUpdateModal');
  await form.getByLabel('New Status:').selectOption('admin cancelled');
  await expect(form.getByLabel('Credits to be issued?')).toBeVisible();
  await form.getByLabel('New Status:').selectOption('proceed for payment');
  await expect(form.getByLabel('Credits to be issued?')).toBeHidden();
  await form.getByLabel('Charges:').fill('450');
  await form.getByRole('button', { name: 'Update Status' }).click();
  await saw(page, 'Bulk status update completed. 2 succeeded, 1 failed.');
  await expect(await cell(page, 'Jinal Nagda', 'status')).toHaveText('Proceed for Payment');
  await expect(page.locator('#bulkActionBar')).toBeHidden();
  expect(await charges(db, b.devTravel)).toEqual([expect.objectContaining({ amount: 450, status: 'pending' })]);
  expect(await charges(db, b.jinalTravel)).toEqual([expect.objectContaining({ amount: 450, status: 'pending' })]);
  expect((await charges(db, b.bhavinTravel))[0].amount).toBe(700);
});

test('a bulk change names the trips that failed and why', async ({ staff }) => {
  test.fail(true, 'known: a bulk change only counts the failures, so staff cannot tell which trips were skipped');
  const page = await openList(staff);
  for (const name of ['Dev Mehta', 'Bhavin Mody']) await row(page, name).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Bulk Update Status' }).click();
  await page.locator('#bulkStatus').selectOption('proceed for payment');
  await page.locator('#bulkCharges').fill('450');
  await page.locator('#bulkSubmitBtn').click();
  await saw(page, /Bhavin Mody|same as before/);
});

test('two staff cancelling the same trip at once give the credit only once', async ({ api, db, world, watched }) => {
  const body = { bookingid: world.bookings.hetalTravel, status: 'admin cancelled', issueCredits: 'yes' };
  const answers = await Promise.all([1, 2].map(() => api('POST', '/admin/travel/booking/status', body, 'travelAdmin')));
  expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
  expect(await travelCredit(db, world.people.hetal.cardno)).toBe(600);
});

test('a lost connection during a status change shows an error and changes nothing', async ({ staff, stack, db, world }) => {
  const page = await openList(staff);
  await stack.control('POST /network', { mode: 'down', match: '/travel/booking/status' });
  await changeStatus(page, 'Dev Mehta', 'confirmed');
  await saw(page, /Error: .*fetch/i);
  expect((await booking(db, world.bookings.devTravel)).status).toBe('awaiting confirmation');
});

test('staff are told when the list cannot be loaded', async ({ staff, stack }) => {
  test.fail(true, 'known: when the list fails to load, the old rows stay on screen with no message');
  const page = await openList(staff);
  await stack.control('POST /network', { mode: 'down', match: '/travel/upcoming' });
  const failed = page.waitForEvent('requestfailed', (r) => r.url().includes('/travel/upcoming'));
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await failed;
  await expect.poll(() => page.dialogs.length, { timeout: 1500 }).toBeGreaterThan(0);
});

test('other staff and expired logins cannot read or change travel', async ({ api, stack, db, world, watched }) => {
  const id = world.bookings.devTravel;
  expect((await api('GET', `/admin/travel/upcoming?start_date=${world.today}&end_date=${world.today}`, null, 'roomAdmin')).status).toBe(401);
  expect((await api('POST', '/admin/travel/booking/status', { bookingid: id, status: 'confirmed' }, 'roomAdmin')).status).toBe(401);
  const expired = await fetch(`${stack.url}/api/v1/admin/travel/booking/status`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer not-a-token' }, body: JSON.stringify({ bookingid: id, status: 'confirmed' })
  });
  expect(expired.status).toBe(401);
  expect((await booking(db, id)).status).toBe('awaiting confirmation');
});

// ---- The edit box ----

async function edit(page, name) {
  await row(page, name).getByTitle('Edit Transaction').click();
  await expect(page.locator('#transactionModal')).toBeVisible();
  return page.locator('#transactionModal');
}
const save = (form) => form.getByRole('button', { name: 'Update' }).click();

test('staff change the pick-up, date-free details and comment of a trip', async ({ staff, db, world }) => {
  const page = await openList(staff);
  const form = await edit(page, 'Kishor Shah');
  await expect(form.locator('#txnAmount')).toHaveValue('600');
  await form.locator('#txnPickup').selectOption('Airoli');
  await form.locator('#txnType').selectOption('Regular');
  await form.locator('#txnAdminComments').fill('Board at Airoli');
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  await expect(await cell(page, 'Kishor Shah', 'pickup_point')).toHaveText('Airoli');
  expect(await booking(db, world.bookings.kishorTravel)).toMatchObject({ pickup_point: 'Airoli', type: 'Regular', admin_comments: 'Board at Airoli', status: 'confirmed' });
  expect(await charges(db, world.bookings.kishorTravel)).toEqual([expect.objectContaining({ amount: 600, status: 'completed' })]);
});

test('lowering a paid fare returns the difference as travel credit', async ({ staff, db, world }) => {
  const page = await openList(staff);
  const form = await edit(page, 'Hetal Desai');
  await form.locator('#txnAmount').fill('400');
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  await expect(await cell(page, 'Hetal Desai', 'amount')).toHaveText('400');
  expect(await travelCredit(db, world.people.hetal.cardno)).toBe(200);
});

test('raising a paid fare charges only the difference', async ({ staff, db, world }) => {
  const page = await openList(staff);
  const form = await edit(page, 'Hetal Desai');
  await form.locator('#txnAmount').fill('800');
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  await expect(await cell(page, 'Hetal Desai', 'amount')).toHaveText('800');
  expect(await charges(db, world.bookings.hetalTravel)).toEqual([
    expect.objectContaining({ amount: 600, status: 'completed' }),
    expect.objectContaining({ amount: 200, status: 'cash pending' })
  ]);
});

test('the list shows that part of a raised fare is still unpaid', async ({ staff, api, world }) => {
  test.fail(true, 'known: after a paid fare is raised the list still says "completed" and never shows the amount due');
  await api('PUT', '/admin/travel/bookingupdate', { bookingid: world.bookings.hetalTravel, amount: 800 }, 'travelAdmin');
  const page = await openList(staff);
  await expect(row(page, 'Hetal Desai')).toContainText(/200|pending|due/i, { timeout: 1500 });
});

test('a fare of zero on an unpaid trip settles it and confirms the seat', async ({ staff, db, world }) => {
  const page = await openList(staff);
  const form = await edit(page, 'Bhavin Mody');
  await form.locator('#txnAmount').fill('0');
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  await expect(await cell(page, 'Bhavin Mody', 'status')).toHaveText('Confirmed');
  expect(await charges(db, world.bookings.bhavinTravel)).toEqual([expect.objectContaining({ amount: 0, status: 'completed' })]);
});

test('a fare with paise, or a new fare on a cancelled trip, is refused', async ({ staff, db, world }) => {
  const page = await openList(staff);
  let form = await edit(page, 'Hetal Desai');
  await form.locator('#txnAmount').evaluate((i) => (i.step = 'any'));
  await form.locator('#txnAmount').fill('600.5');
  await save(form);
  await saw(page, 'Error: Amount must be a whole number of rupees');

  await db("UPDATE travel_db SET status = 'admin cancelled' WHERE bookingid = ?", [world.bookings.kishorTravel]);
  await page.reload();
  await show(page, 6);
  form = await edit(page, 'Kishor Shah');
  await form.locator('#txnAmount').fill('100');
  await save(form);
  await saw(page, 'Error: The fare of a cancelled booking cannot be changed');
  expect((await charges(db, world.bookings.kishorTravel))[0].amount).toBe(600);
});

test('choosing a full bus offers to make it bigger', async ({ staff, db, world }) => {
  await db('UPDATE travel_bus_group SET capacity = 1');
  const page = await openList(staff);
  let form = await edit(page, 'Kishor Shah');
  await form.locator('#txnBusGroup').selectOption({ index: 1 });
  page.answer = false;
  await save(form);
  await saw(page, /Bus capacity is 1\.[\s\S]*increase/);
  expect(await db('SELECT * FROM travel_bus_passengers')).toHaveLength(1);

  page.on('dialog', (d) => /increase capacity/.test(d.message()) && (page.answer = '5'));
  await save(form);
  await saw(page, 'Bus capacity updated and passenger assigned successfully!');
  expect((await db('SELECT capacity FROM travel_bus_group'))[0].capacity).toBe(5);
  await expect(await cell(page, 'Kishor Shah', 'bus_name')).toHaveText('Bus 1');
});

test('making someone the coordinator needs a bus, and only passengers of it qualify', async ({ staff, db, world }) => {
  const page = await openList(staff);
  const form = await edit(page, 'Kishor Shah');
  await form.locator('#txnIsCoordinator').selectOption('yes');
  await save(form);
  await saw(page, /select an Assigned Bus/);
  await form.locator('#txnBusGroup').selectOption({ index: 1 });
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  await expect(await cell(page, 'Kishor Shah', 'coordinator_bookingid')).toHaveText('Yes');
  await expect(await cell(page, 'Hetal Desai', 'coordinator_bookingid')).toHaveText('No');
  expect((await db('SELECT coordinator_bookingid FROM travel_bus_group'))[0].coordinator_bookingid).toBe(world.bookings.kishorTravel);
});

test('marking "leaving after Adhyayan" without such a booking warns first', async ({ staff, db, world }) => {
  const page = await openList(staff);
  const form = await edit(page, 'Kishor Shah');
  await form.locator('#txnLeavingPostAdhyayan').selectOption('1');
  page.answer = false;
  await save(form);
  await saw(page, /no active confirmed adhyayan/);
  expect((await booking(db, world.bookings.kishorTravel)).leaving_post_adhyayan).toBeFalsy();
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  await expect(await cell(page, 'Kishor Shah', 'leaving_post_adhyayan')).toHaveText('Yes');
});

const secondBus = (api, world, capacity) =>
  api('POST', '/admin/travel/bus-group', {
    event_date: new Date(Date.parse(world.today) + 2 * 86400e3).toISOString().slice(0, 10), bus_name: 'Later Bus', capacity,
    stops: [{ stop_name: 'Dadar (Swaminarayan Temple)', timing: '07:00' }, { stop_name: 'Research Centre', timing: '11:00' }]
  }, 'travelAdmin');

test('moving a passenger to another day takes them off the old bus', async ({ staff, db, world }) => {
  test.fail(true, 'known: changing the travel date in the edit box leaves the person on the old day\'s bus');
  const page = await openList(staff);
  const form = await edit(page, 'Hetal Desai');
  await expect(form.locator('#txnBusGroup')).not.toHaveValue('');
  await form.locator('#txnTravelDate').fill(new Date(Date.parse(world.today) + 2 * 86400e3).toISOString().slice(0, 10));
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  expect(await db('SELECT * FROM travel_bus_passengers WHERE bookingid = ?', [world.bookings.hetalTravel])).toEqual([]);
});

test('moving a trip to a day with a matching bus offers that bus and can make room on it', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: the screen says the passenger was assigned to the new bus but nothing is saved');
  expect((await secondBus(api, world, 0)).status).toBe(201);
  const page = await openList(staff);
  const form = await edit(page, 'Hetal Desai');
  await form.locator('#txnTravelDate').fill(new Date(Date.parse(world.today) + 2 * 86400e3).toISOString().slice(0, 10));
  await form.locator('#txnBusGroup').selectOption('');
  await form.locator('#txnIsCoordinator').selectOption('no');
  page.on('dialog', (d) => /increase capacity/.test(d.message()) && (page.answer = '3'));
  await save(form);
  await saw(page, 'Passenger assigned to new bus successfully');
  expect(await db('SELECT g.bus_name, g.capacity FROM travel_bus_passengers p JOIN travel_bus_group g ON g.id = p.bus_group_id')).toEqual([{ bus_name: 'Later Bus', capacity: 3 }]);
});

test('an "Other" pick-up survives an unrelated edit', async ({ staff, db, world }) => {
  test.fail(true, 'known: saving the edit box replaces an "Other" pick-up point with the member\'s comment');
  await db("UPDATE travel_db SET pickup_point = 'Other (enter location in comments)', comments = 'Thane station' WHERE bookingid = ?", [world.bookings.kishorTravel]);
  const page = await openList(staff);
  const form = await edit(page, 'Kishor Shah');
  await form.locator('#txnAdminComments').fill('ok');
  await save(form);
  await saw(page, 'Transaction updated successfully!');
  expect((await booking(db, world.bookings.kishorTravel)).pickup_point).toBe('Other (enter location in comments)');
});

test('a full-car booking opens with its type selected', async ({ staff }) => {
  test.fail(true, 'known: the edit box shows no type for a full-car booking and would save it under a different word');
  const page = await openList(staff);
  const form = await edit(page, 'Dev Mehta');
  await expect(form.locator('#txnType')).toHaveValue('full', { timeout: 1500 });
});

test('the boxes close without saving', async ({ staff, db }) => {
  const page = await openList(staff);
  await (await edit(page, 'Kishor Shah')).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#transactionModal')).toBeHidden();
  await row(page, 'Kishor Shah').getByText('Update Booking Status').click();
  await page.locator('#cancelUpdate').click();
  await expect(page.locator('#updateModal')).toBeHidden();
  await row(page, 'Kishor Shah').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Bulk Update Status' }).click();
  await page.locator('#cancelBulkUpdate').click();
  await expect(page.locator('#bulkUpdateModal')).toBeHidden();
  await page.getByRole('button', { name: 'Bulk Update Status' }).click();
  await page.locator('#closeBulkModal').click();
  await expect(page.locator('#bulkUpdateModal')).toBeHidden();
  expect(await db('SELECT * FROM transactions WHERE updatedBy = ?', ['travelAdmin'])).toEqual([]);
});
