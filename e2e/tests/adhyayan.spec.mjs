// Adhyayan set-up: the menus, creating, editing, opening, deleting, the report per place and the PGS report.
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const downloaded = async (page, press) => {
  const [file] = await Promise.all([page.waitForEvent('download'), press()]);
  const book = XLSX.read(fs.readFileSync(await file.path()));
  return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
};
const row = (page, text) => page.locator('tbody tr:not(.detail-row)', { hasText: text });
const seats = async (db, id) => (await db('SELECT total_seats t, available_seats a, status s FROM shibir_db WHERE id = ?', [id]))[0];

async function fill(page, values) {
  const form = { name: 'Samadhi Sadhan Adhyayan', speaker: 'Pujya Naya Speaker', seats: '40', amount: '600', location: 'Research Centre', food: 'Yes', comments: '', link: '', ...values };
  await page.getByLabel('Name:').fill(form.name);
  await page.getByLabel('Location:').selectOption(form.location);
  await page.getByLabel('Start Date:').fill(form.start);
  await page.getByLabel('End Date:').fill(form.end);
  await page.getByLabel('Speaker:').fill(form.speaker);
  await page.getByLabel('Total Seats:').fill(form.seats);
  await page.getByLabel('Amount:').fill(form.amount);
  await page.getByLabel('Food Allowed?:').selectOption(form.food);
  await page.getByLabel('Comments:').fill(form.comments);
  await page.getByLabel('WhatsApp Group Link:').fill(form.link);
}
const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);

test('office staff create a Research Centre Adhyayan from the menu: three sessions a day and a short link', async ({ staff, world, db }) => {
  const page = await staff('officeAdmin');
  await page.getByRole('link', { name: 'Adhyayan Management' }).click();
  await page.getByRole('link', { name: 'Add New Adhyayan' }).click();

  await page.getByRole('button', { name: 'Create Adhyayan' }).click();
  expect(await page.getByLabel('Name:').evaluate((e) => e.validity.valueMissing), 'an empty form is not sent').toBe(true);

  await fill(page, { start: day(world, 40), end: day(world, 41), link: 'https://chat.whatsapp.com/AbCd1234' });
  await page.getByRole('button', { name: 'Create Adhyayan' }).click();
  await saw(page, 'Success: Created Adhyayan');
  await expect(page.getByLabel('Name:')).toHaveValue('');

  const [made] = await db("SELECT * FROM shibir_db WHERE name = 'Samadhi Sadhan Adhyayan'");
  expect(made).toMatchObject({ total_seats: 40, available_seats: 40, amount: 600, location: 'Research Centre', status: 'open', updatedBy: 'officeAdmin' });
  const sessions = await db('SELECT session_number n, type, date, start_time t FROM shibir_sessions WHERE shibir_id = ? ORDER BY session_number', [made.id]);
  expect(sessions.map((s) => `${s.n} ${s.type} ${s.date} ${s.t}`)).toEqual([
    `1 regular ${day(world, 40)} 10:00:00`, `2 regular ${day(world, 40)} 15:45:00`, `3 regular ${day(world, 41)} 10:00:00`,
    `4 regular ${day(world, 41)} 15:45:00`, `5 MV ${day(world, 40)} 04:30:00`, `6 MV ${day(world, 41)} 04:30:00`
  ]);
  expect(await db('SELECT target_url FROM short_links WHERE slug = ?', [`a${made.id}`])).toEqual([{ target_url: 'https://chat.whatsapp.com/AbCd1234' }]);
});

test('the same speaker on the same day is refused, another centre gets no sessions, and a cut connection is said out loud', async ({ staff, world, stack, db }) => {
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/createAdhyayan.html');
  await fill(page, { speaker: 'Pujya Test Speaker', start: world.events.adhyayan.start, end: world.events.adhyayan.end });
  await page.getByRole('button', { name: 'Create Adhyayan' }).click();
  await saw(page, 'Error: Adhyayan Already Exists');
  await expect(page.getByLabel('Name:'), 'what was typed stays').toHaveValue('Samadhi Sadhan Adhyayan');

  await page.getByLabel('Location:').selectOption('Dhule');
  await page.getByLabel('Speaker:').fill('Pujya Naya Speaker');
  await stack.control('POST /network', { mode: 'down', match: '/adhyayan/create' });
  await page.getByRole('button', { name: 'Create Adhyayan' }).click();
  await saw(page, 'Failed to create Adhyayan');
  await stack.control('POST /network', { mode: 'up' });
  await page.getByRole('button', { name: 'Create Adhyayan' }).click();
  await saw(page, 'Success: Created Adhyayan');
  const [made] = await db("SELECT id, location FROM shibir_db WHERE name = 'Samadhi Sadhan Adhyayan'");
  expect(made.location).toBe('Dhule');
  expect(await db('SELECT id FROM shibir_sessions WHERE shibir_id = ?', [made.id])).toEqual([]);
});

test('an Adhyayan that ends before it starts is refused', async ({ staff, world, db }) => {
  test.fail(true, 'known: nothing checks that the end date is after the start date');
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/createAdhyayan.html');
  await fill(page, { start: day(world, 45), end: day(world, 43) });
  await page.getByRole('button', { name: 'Create Adhyayan' }).click();
  await saw(page, /success|error/i);
  expect(await db("SELECT id FROM shibir_db WHERE name = 'Samadhi Sadhan Adhyayan'")).toEqual([]);
});

test('pressing Create twice quickly makes one Adhyayan', async ({ staff, world, db }) => {
  test.fail(true, 'known: the button stays live and the duplicate check does not hold under two requests at once');
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/createAdhyayan.html');
  await fill(page, { start: day(world, 40), end: day(world, 42) });
  const held = [];
  await page.route('**/adhyayan/create', (route) => (route.request().method() === 'POST' ? held.push(route) : route.continue()));
  await page.getByRole('button', { name: 'Create Adhyayan' }).dblclick();
  // Both are let go together. A page that sends only one is let go after a moment.
  await expect.poll(() => held.length, { timeout: 1500 }).toBe(2).catch(() => {});
  held.forEach((r) => r.continue());
  await expect.poll(() => page.dialogs.length).toBe(held.length);
  expect(await db("SELECT id FROM shibir_db WHERE name = 'Samadhi Sadhan Adhyayan'")).toHaveLength(1);
});

test('editing seats moves the seats left, moving dates moves the sessions, and the link can be copied', async ({ staff, world, stack, context, db }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stack.panel });
  const e = world.events.adhyayan;
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/fetchAllAdhyayan.html');
  await row(page, e.name).getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Name:')).toHaveValue(e.name);
  await expect(page.getByLabel(/Available Seats/)).toHaveValue('18');
  await page.getByRole('button', { name: 'Copy' }).click();
  await saw(page, 'Shortlink copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${stack.url}/go/a${e.id}`);

  await page.getByLabel(/Total Seats/).fill('25');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'updated successfully');
  await page.waitForURL(/fetchAllAdhyayan/);
  expect(await seats(db, e.id)).toMatchObject({ t: 25, a: 23 });

  await row(page, e.name).getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Name:')).toHaveValue(e.name);
  await page.getByLabel(/Available Seats/).fill('7');
  await page.getByLabel('Start Date:').fill(day(world, 50));
  await page.getByLabel('End Date:').fill(day(world, 52));
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForURL(/fetchAllAdhyayan/);
  expect(await seats(db, e.id)).toMatchObject({ t: 25, a: 7 });
  const dates = await db('SELECT DISTINCT date FROM shibir_sessions WHERE shibir_id = ? ORDER BY date', [e.id]);
  expect(dates.map((d) => d.date)).toEqual([day(world, 50), day(world, 51), day(world, 52)]);
  expect(await db("SELECT COUNT(*) n FROM shibir_booking_db WHERE shibir_id = ? AND status <> 'cancelled'", [e.id]), 'bookings are left alone').toEqual([{ n: 2 }]);

  await row(page, e.name).getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Name:')).toHaveValue(e.name);
  await page.getByLabel(/Total Seats/).fill('2');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForURL(/fetchAllAdhyayan/);
  expect((await seats(db, e.id)).a, 'seats left never goes below zero').toBe(0);
});

test('the length cannot change once attendance is recorded', async ({ staff, world, db }) => {
  const e = world.events.adhyayanNow;
  await db('INSERT INTO shibir_attendance_records (shibir_id, bookingid, cardno, session_number, attended, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, 1, 1, ?, NOW(), NOW())',
    [e.id, world.bookings.chiragAdhyayan, world.people.chirag.cardno, 'admin']);
  const page = await staff('adhyayanAdmin', `/admin/adhyayan/updateAdhyayan.html?id=${e.id}`);
  await expect(page.getByLabel('Name:')).toHaveValue(e.name);
  await page.getByLabel('End Date:').fill(day(world, 4));
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'Cannot change shibir duration because attendance records already exist');
  expect(await db('SELECT end_date FROM shibir_db WHERE id = ?', [e.id])).toEqual([{ end_date: e.end }]);
});

test('open, close, delete and re-instate from the list, saying No first', async ({ staff, world, db, sent }) => {
  const e = world.events.adhyayan;
  await db("UPDATE card_db SET token = 'ExponentPushToken[hetal]' WHERE cardno = ?", [world.people.hetal.cardno]);
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/fetchAllAdhyayan.html');
  await expect(row(page, e.name).getByRole('cell')).toContainText([e.name, 'Research Centre', 'Pujya Test Speaker']);
  page.answer = false;
  await row(page, e.name).getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect((await seats(db, e.id)).s).toBe('open');

  await row(page, e.name).getByRole('button', { name: 'Close' }).click();
  await saw(page, 'Adhyayan status updated');
  await expect(row(page, e.name).getByRole('button', { name: 'Open' })).toBeVisible();
  expect((await seats(db, e.id)).s).toBe('closed');
  await row(page, e.name).getByRole('button', { name: 'Open' }).click();
  await expect(row(page, e.name).getByRole('button', { name: 'Close' })).toBeVisible();

  await row(page, e.name).getByRole('link', { name: 'Delete' }).click();
  await saw(page, 'Shibir marked as deleted');
  await expect(row(page, e.name).getByRole('button', { name: 'Re-instate' })).toBeVisible();
  await expect(row(page, e.name).getByRole('link', { name: 'Delete' })).toHaveCount(0);
  expect((await seats(db, e.id)).s).toBe('deleted');
  await expect.poll(async () => (await sent()).push.map((p) => `${p.to} ${p.title}`)).toContain('ExponentPushToken[hetal] Adhyayan Cancelled by Admin');

  await row(page, e.name).getByRole('button', { name: 'Re-instate' }).click();
  await expect(row(page, e.name).getByRole('button', { name: 'Close' })).toBeVisible();
  expect((await seats(db, e.id)).s).toBe('open');
});

test('a failed open or delete is reported and nothing changes', async ({ staff, world, stack, db }) => {
  const e = world.events.adhyayan;
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/fetchAllAdhyayan.html');
  await expect(row(page, e.name)).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '(PUT|DELETE) /api/v1/admin/adhyayan/' });
  await row(page, e.name).getByRole('button', { name: 'Close' }).click();
  await saw(page, /Error: .*fetch/);
  await row(page, e.name).getByRole('link', { name: 'Delete' }).click();
  await expect.poll(() => page.dialogs.filter((d) => /Error/.test(d)).length).toBe(2);
  expect((await seats(db, e.id)).s).toBe('open');
});

test('the Research Centre report shows the right counts, opens and closes, and downloads them', async ({ staff, world, db }) => {
  const e = world.events.adhyayan;
  const page = await staff('adhyayanAdmin');
  await page.getByRole('link', { name: 'Adhyayan Management' }).click();
  await page.getByRole('link', { name: 'Adhyayan Summary Report' }).click();
  await page.getByRole('link', { name: 'RC Adhyayan Summary Report' }).click();

  const cells = row(page, e.name).getByRole('cell');
  await expect(cells.nth(8)).toHaveText('1'); // confirmed: hetal
  await expect(cells.nth(9)).toHaveText('1'); // unpaid: bhavin
  await expect(cells.nth(10)).toHaveText('0');
  await expect(cells.nth(13)).toHaveText('20');
  await expect(cells.nth(14)).toHaveText('18');
  await expect(page.locator('tbody tr:not(.detail-row)', { hasText: 'Kolkata Adhyayan' })).toHaveCount(0);

  await page.getByPlaceholder('Search...').fill('moksha');
  await expect(row(page, world.events.adhyayanFull.name)).toBeVisible();
  await expect(row(page, e.name)).toBeHidden();
  await page.getByPlaceholder('Search...').fill('');

  await row(page, e.name).getByRole('button', { name: 'Close' }).click();
  await saw(page, 'Adhyayan status updated');
  await expect(row(page, e.name).getByRole('button', { name: 'Open' })).toBeVisible();
  expect((await seats(db, e.id)).s).toBe('closed');

  const file = await downloaded(page, () => page.getByRole('button', { name: 'Download Excel' }).click());
  expect(file.find((r) => r.name === e.name)).toMatchObject({ confirmed_count: 1, pending_count: 1, waitlist_count: 0, total_seats: 20, available_seats: 18, status: 'closed' });
  expect(file.map((r) => r.location)).toEqual(file.map(() => 'Research Centre'));

  await row(page, e.name).getByRole('cell').nth(8).getByRole('link').click();
  await expect(page.getByRole('row', { name: /Hetal Desai/ })).toBeVisible();
});

test('the quick actions copy the right links, show attendance totals and open the group audit', async ({ staff, world, stack, context, db, sent }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stack.panel });
  const e = world.events.adhyayanNow;
  await db('INSERT INTO shibir_attendance_records (shibir_id, bookingid, cardno, session_number, attended, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, 2, 1, ?, NOW(), NOW())',
    [e.id, world.bookings.chiragAdhyayan, world.people.chirag.cardno, 'admin']);
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/adhyayanReport.html?location=Research%20Centre');
  await row(page, e.name).getByText('▶').click();
  const clip = () => page.evaluate(() => navigator.clipboard.readText());

  await page.getByRole('button', { name: /Copy Adhyayan Link/ }).filter({ visible: true }).click();
  await saw(page, 'Adhyayan link copied');
  expect(await clip()).toBe(`https://aashray.vitraagvigyaan.org/adhyayan/${e.id}`);
  await page.getByRole('button', { name: /Copy WhatsApp Shortlink/ }).filter({ visible: true }).click();
  await saw(page, 'WhatsApp Shortlink copied');
  expect(await clip()).toBe(`${stack.url}/go/a${e.id}`);
  await page.getByRole('button', { name: /Copy Feedback Link/ }).filter({ visible: true }).click();
  await saw(page, 'Feedback link copied');
  expect(await clip()).toBe(`https://aashray.vitraagvigyaan.org/adhyayan/feedback/${e.id}`);

  await page.getByRole('button', { name: /Attendance Summary/ }).filter({ visible: true }).click();
  const summary = page.locator('#attendanceSummaryTable');
  await expect(summary.getByRole('row', { name: 'Session 1 1 0 1' })).toBeVisible();
  await expect(summary.getByRole('row', { name: 'Session 2 1 1 0' })).toBeVisible();
  const file = await downloaded(page, () => page.locator('#attendanceSummaryDownload button').click());
  expect(file[1]).toEqual({ session: 'Session 2', total_registrants: 1, total_attended: 1, total_absentees: 0 });
  await page.locator('#attendanceSummaryModal .close-modal').click();
  await expect(summary).toBeHidden();

  await page.getByRole('button', { name: /Audit & Send Reminders/ }).filter({ visible: true }).click();
  await page.getByRole('button', { name: /Missing from Group/ }).click();
  await expect(page.locator('#tableMissing')).toContainText('Chirag Lodha');
  await page.getByRole('button', { name: /Send Template Reminder to All Missing/ }).click();
  await expect.poll(async () => (await sent()).whatsapp.map((m) => m.to)).toContainEqual(expect.stringContaining(world.people.chirag.phone));
});

test('each place picks up its own scanner pages from the report', async ({ staff, world, context }) => {
  const e = world.events.adhyayanNow;
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/adhyayanReport.html?location=Research%20Centre');
  for (const [nth, name] of [[11, 'ScanTap'], [12, 'ScanMob']]) {
    await context.addInitScript(() => {
      if (location.pathname.includes('ScanMob')) navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
    });
    const [popup] = await Promise.all([context.waitForEvent('page'), row(page, e.name).getByRole('cell').nth(nth).locator('select').selectOption('2')]);
    await expect(popup).toHaveURL(new RegExp(`adhyayanAttendance${name}\\.html\\?shibir_id=${e.id}&session=2`));
    await popup.close();
  }
});

for (const [role, place, event] of [['adhyayanAdminKol', 'Kolkata', 'adhyayanKolkata'], ['adhyayanAdminRaj', 'Rajnandgaon', 'adhyayanRajnandgaon'], ['adhyayanAdminDhu', 'Dhule', 'adhyayanDhule']]) {
  test(`${place} staff reach their own report from home and see only their Adhyayans and people`, async ({ staff, world }) => {
    const page = await staff(role);
    await page.getByRole('link', { name: `${place} Adhyayan Report` }).click();
    await expect(page.locator('tbody tr:not(.detail-row)')).toHaveCount(1);
    await expect(row(page, world.events[event].name)).toBeVisible();
    await row(page, world.events[event].name).getByRole('cell').nth(8).getByRole('link').click();
    await expect(page.getByRole('row', { name: /Dev Mehta/ })).toBeVisible();
    await expect(page.locator('#waitlistTable tbody tr')).toHaveCount(1);
  });
}

test('the read-only role sees no way to change the report, and the past report sessions are locked for it', async ({ staff, world, api, db }) => {
  const e = world.events.adhyayanPast;
  const page = await staff('adhyayanAdminReadOnly');
  await page.getByRole('link', { name: 'Adhyayan Management' }).click();
  await page.getByRole('link', { name: 'RC Adhyayan Summary Report' }).click();
  await expect(row(page, world.events.adhyayan.name)).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Open|Close)$/ })).toHaveCount(0);
  await row(page, world.events.adhyayan.name).getByText('▶').click();
  await expect(page.getByRole('link', { name: /Register Mumukshu/ })).toHaveCount(0);
  await row(page, world.events.adhyayan.name).getByRole('cell').nth(8).getByRole('link').click();
  await expect(page.getByRole('row', { name: /Hetal Desai/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Update Booking Status' })).toHaveCount(0);

  for (const [method, path] of [['DELETE', `${e.id}/sessions/1`], ['POST', `${e.id}/sessions/restore`]]) {
    expect((await api(method, `/admin/adhyayan/reports/${path}`, null, 'adhyayanAdminReadOnly')).status).toBe(401);
  }
  expect((await api('GET', '/admin/adhyayan/fetchALLadhyayan', null, 'foodAdmin')).status).toBe(401);
  expect((await api('PUT', '/admin/adhyayan/1/closed', null)).status).toBe(401);
});

test('the PGS report lists only Param Gyaan Sabha, with counts, open and close, search and download', async ({ staff, world, db }) => {
  const e = world.events.adhyayan;
  await db("UPDATE shibir_db SET name = 'Param Gyaan Sabha Parli' WHERE id = ?", [e.id]);
  await db("UPDATE shibir_db SET name = 'Param Gyaan Sabha Full' WHERE id = ?", [world.events.adhyayanFull.id]);
  const page = await staff('adhyayanAdmin', '/admin/adhyayan/adhyayanCentre.html');
  await page.getByRole('link', { name: 'PGS Summary Report' }).click();
  await expect(page.locator('#adhyayanTable tr')).toHaveCount(2);
  const cells = row(page, 'Sabha Parli').getByRole('cell');
  await expect(cells.nth(7)).toHaveText('1');
  await expect(cells.nth(8)).toHaveText('1');
  await expect(cells.nth(9)).toHaveText('20');
  await expect(row(page, 'Sabha Full').getByRole('cell').nth(10)).toHaveText('1');

  page.answer = false;
  await row(page, 'Sabha Parli').getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  await row(page, 'Sabha Parli').getByRole('button', { name: 'Close' }).click();
  await expect(row(page, 'Sabha Parli').getByRole('button', { name: 'Open' })).toBeVisible();
  expect((await seats(db, e.id)).s).toBe('closed');
  await row(page, 'Sabha Parli').getByRole('button', { name: 'Open' }).click();
  await expect(row(page, 'Sabha Parli').getByRole('button', { name: 'Close' })).toBeVisible();

  await page.getByPlaceholder('Search...').fill('full');
  await expect(row(page, 'Sabha Parli')).toBeHidden();
  const file = await downloaded(page, () => page.getByRole('button', { name: 'Download Excel' }).click());
  expect(file.map((r) => [r.name, r.confirmed_count, r.pending_count, r.waitlist_count])).toEqual([['Param Gyaan Sabha Parli', 1, 1, 0], ['Param Gyaan Sabha Full', 0, 0, 1]]);
});
