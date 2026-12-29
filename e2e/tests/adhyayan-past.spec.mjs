// The Past Adhyayan Report: who attended fully, partly or not at all, its downloads, and tidying unused sessions.
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

const PAGE = '/admin/adhyayan/pastAdhyayanReport.html';
const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);
const row = (page, text) => page.locator('#summaryTableBody tr', { hasText: text });
const PAST = 'Apurva Avsar Adhyayan';
const OLDER = 'Vachanamrut Adhyayan';

/**
 * Adds to the past Adhyayan (Sonal attended all three lectures): Hetal attended one, Asha none, Sonal and Asha one early
 * morning. A second, older Adhyayan has two lectures, one held: Tricky came, Asha did not.
 */
async function history(db, world) {
  const past = world.events.adhyayanPast.id;
  let n = 0;
  const shibir = (id, name, speaker, from) =>
    db(`INSERT INTO shibir_db (id, name, speaker, month, start_date, end_date, total_seats, available_seats, food_allowed, amount, location, comments, status, updatedBy, createdAt, updatedAt)
        VALUES (?, ?, ?, 'x', ?, ?, 20, 18, 1, 0, 'Research Centre', '', 'open', 'admin', NOW(), NOW())`, [id, name, speaker, day(world, from), day(world, from + 1)]);
  const session = (id, number, type, from) =>
    db("INSERT INTO shibir_sessions (shibir_id, session_number, type, date, start_time, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, '10:00:00', 'admin', NOW(), NOW())", [id, number, type, day(world, from)]);
  const comes = async (id, who, ...attended) => {
    const bookingid = `e2e00000-0000-4000-8000-00000000070${n++}`;
    const card = world.people[who].cardno;
    await db("INSERT INTO shibir_booking_db (bookingid, cardno, shibir_id, status, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'confirmed', 'USER', NOW(), NOW())", [bookingid, card, id]);
    for (const s of attended) await mark(id, bookingid, card, s);
  };
  const mark = (id, bookingid, card, s) =>
    db("INSERT INTO shibir_attendance_records (shibir_id, bookingid, cardno, session_number, attended, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, 1, 'admin', NOW(), NOW())", [id, bookingid, card, s]);

  await session(past, 4, 'MV', -5);
  await mark(past, world.bookings.sonalAdhyayan, world.people.sonal.cardno, 4);
  await comes(past, 'hetal', 1);
  await comes(past, 'asha', 4);
  await shibir(50, OLDER, 'Pujya Other Speaker', -40);
  await session(50, 1, 'regular', -40);
  await session(50, 2, 'regular', -39);
  await comes(50, 'tricky', 1);
  await comes(50, 'asha');
  return { shibir, session, comes };
}
async function open(staff, role = 'adhyayanAdmin') {
  const page = await staff(role, '/admin/adhyayan/index.html');
  await page.getByRole('link', { name: 'Past Adhyayan Report' }).click();
  await expect(page.locator('#summaryTableBody')).not.toContainText('Loading');
  return page;
}
const numbers = async (page, name) => (await row(page, name).locator('td').allInnerTexts()).slice(5, 10).map((t) => t.replace(/[^\dNA/]/g, ''));
const kpis = (page) => page.locator('.kpi-value').allInnerTexts();
const file = async (page, press) => {
  const [download] = await Promise.all([page.waitForEvent('download'), press()]);
  const book = XLSX.read(fs.readFileSync(await download.path()));
  return { name: download.suggestedFilename(), rows: XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' }) };
};

test('lectures, early mornings and both together each add up', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff);
  expect(await numbers(page, PAST)).toEqual(['3', '3', '1', '1', '1']);
  expect(await numbers(page, OLDER)).toEqual(['1', '2', '1', '0', '1']);
  await expect.poll(() => kpis(page)).toEqual(['2', '5', '2', '2']);

  await page.getByRole('button', { name: 'Morning Vanchan' }).click();
  expect(await numbers(page, PAST)).toEqual(['1', '3', '2', '0', '1']);
  expect(await numbers(page, OLDER)).toEqual(['N/A', '2', 'N/A', 'N/A', 'N/A']);
  await expect.poll(() => kpis(page)).toEqual(['2', '5', '2', '1']);
  await expect(page.getByText('Full Attended (MV)')).toBeVisible();

  await page.getByRole('button', { name: 'Combined' }).click();
  expect(await numbers(page, PAST)).toEqual(['4', '3', '1', '2', '0']);
  await expect.poll(() => kpis(page)).toEqual(['2', '5', '2', '1']);
  await expect(page.getByText('100% Full (All)')).toBeVisible();
  await page.getByRole('button', { name: 'Regular Lectures' }).click();
  await expect.poll(() => kpis(page)).toEqual(['2', '5', '2', '2']);
});

test('time ranges, search, speaker and sorting narrow and order the list', async ({ staff, world, db }) => {
  const { shibir } = await history(db, world);
  await shibir(51, 'Half Year Adhyayan', 'Pujya Other Speaker', -150);
  await shibir(52, 'Excluded Adhyayan', 'Nilesh Speaker', -20);
  const page = await open(staff);
  const names = page.locator('#summaryTableBody .col-topic');
  await expect(names).toHaveText([PAST, OLDER]);
  await page.getByRole('button', { name: 'Last 6 Months' }).click();
  await expect(names).toHaveText([PAST, OLDER, 'Half Year Adhyayan']);
  await page.locator('th[data-sort="start_date"]').click();
  await expect(names).toHaveText(['Half Year Adhyayan', OLDER, PAST]);
  await page.locator('th[data-sort="name"]').click();
  await expect(names).toHaveText([PAST, 'Half Year Adhyayan', OLDER]);
  await page.locator('th[data-sort="total_registered"]').click();
  await expect(names).toHaveText([PAST, OLDER, 'Half Year Adhyayan']);
  await page.locator('th[data-sort="total_attended"]').click();
  await page.locator('th[data-sort="total_attended"]').click();
  await expect(names.first()).toHaveText('Half Year Adhyayan');
  await page.locator('th[data-sort="total_regular_sessions"]').click();
  await expect(names.first()).toHaveText(PAST);
  await page.locator('th[data-sort="no_of_days"]').click();
  await expect(names.last()).toHaveText(PAST);

  await page.getByTitle('Filter by Speaker').selectOption('Pujya Other Speaker');
  await expect(names).toHaveCount(2);
  await page.getByPlaceholder('Search topic or speaker...').fill('vachan');
  await expect(names).toHaveText([OLDER]);
  await page.getByPlaceholder('Search topic or speaker...').fill('zzz');
  await expect(page.getByText('No Adhyayans match your search criteria.')).toBeVisible();
  await page.getByPlaceholder('Search topic or speaker...').fill('');
  await page.getByTitle('Filter by Speaker').selectOption('');

  await page.getByRole('button', { name: 'Custom Range' }).click();
  await expect(names).toHaveCount(2);
  await page.locator('#customStartDate').fill(day(world, -45));
  await page.locator('#customEndDate').fill(day(world, -35));
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(names).toHaveText([OLDER]);
  await page.locator('#customStartDate').fill(day(world, -300));
  await page.locator('#customEndDate').fill(day(world, -250));
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('No past Adhyayans found in this date range.')).toBeVisible();

  await page.locator('#customStartDate').fill(day(world, -1));
  await page.locator('#customEndDate').fill(day(world, -30));
  await page.getByRole('button', { name: 'Apply' }).click();
  await saw(page, 'Start date cannot be after end date');
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Custom Range' }).click();
  await saw(page, 'Start date cannot be after end date');
  await expect(row(page, 'Start date cannot be after end date.')).toBeVisible();
  await page.getByRole('button', { name: /All Absentees/ }).click();
  await expect(page.locator('#allAbsenteesTableBody')).toContainText('Start date cannot be after end date.');
  await page.keyboard.press('Escape');

  await page.locator('#customStartDate').fill('');
  await page.getByRole('button', { name: 'Apply' }).click();
  await saw(page, 'Please select both start date and end date');
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Custom Range' }).click();
  await saw(page, 'Please select both start date and end date');

  await page.evaluate(() => (window.print = () => (window.printed = true)));
  await page.getByRole('button', { name: /Print/ }).click();
  expect(await page.evaluate(() => window.printed)).toBe(true);
});

test('each count opens the people behind it, searchable, with a WhatsApp link and a download', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff);
  const people = page.locator('#participantTableBody tr');
  const close = () => page.locator('#modalCloseBtn').click();

  await row(page, PAST).locator('.col-full button').click();
  await expect(people).toHaveCount(1);
  await expect(people.first()).toContainText('Sonal Bafna');
  await expect(people.first()).toContainText('3 of 3 sessions');
  await expect(people.first().getByRole('link', { name: /WhatsApp/ })).toHaveAttribute('href', `https://wa.me/91${world.people.sonal.phone}`);
  await close();

  await row(page, PAST).locator('.col-partial button').click();
  await expect(people.first()).toContainText('Hetal Desai');
  await expect(people.first()).toContainText('1 of 3 sessions');
  await expect(people.first().getByTitle('Lecture Session 1: Present')).toBeVisible();
  await expect(people.first().getByTitle('Lecture Session 2: Absent')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalTitle')).toBeHidden();

  await row(page, PAST).locator('.col-absent button').click();
  await expect(people.first()).toContainText('Asha Mehta');
  await page.locator('#participantModal').click({ position: { x: 5, y: 5 } });

  await row(page, PAST).locator('.col-registered button').click();
  await expect(page.getByText('3 participant(s) (PR: 0 | Non-PR: 3)')).toBeVisible();
  const search = page.getByPlaceholder('Search participant by name, card, mobile...');
  await search.fill(world.people.hetal.phone);
  await expect(page.getByText('1 of 3 participant(s)')).toBeVisible();
  await search.fill('nobody');
  await expect(page.getByText('No participants match your search.')).toBeVisible();
  await search.fill('');
  const list = await file(page, () => page.getByRole('button', { name: /Export List/ }).click());
  expect(list.rows[0].slice(0, 6)).toEqual(['Total Participants', 3, 'PR', 0, 'Non-PR', 3]);
  expect(list.rows.slice(3).map((r) => [r[1], r[2], r[7]])).toEqual([
    [world.people.asha.cardno, 'Asha Mehta', '0 of 3 sessions'],
    [world.people.hetal.cardno, 'Hetal Desai', '1 of 3 sessions'],
    [world.people.sonal.cardno, 'Sonal Bafna', '3 of 3 sessions']
  ]);
  await close();

  await row(page, OLDER).locator('.col-full button').click();
  await expect(people.first()).toContainText(world.people.tricky.name);
  await close();

  await page.getByRole('button', { name: 'Morning Vanchan' }).click();
  await row(page, PAST).locator('.col-full button').click();
  await expect(people).toHaveCount(2);
  await expect(people.first()).toContainText('1 of 1 MV days');
  await expect(people.first().getByTitle('Morning Vanchan Day 1: Present')).toBeVisible();
  await close();
  await page.getByRole('button', { name: 'Combined' }).click();
  await row(page, PAST).locator('.col-partial button').click();
  await expect(people.filter({ hasText: 'Hetal' })).toContainText('1 of 4 total sessions');
  await expect(people.filter({ hasText: 'Hetal' }).getByTitle('Morning Vanchan Day 1: Absent')).toBeVisible();
});

test('the three downloads carry the same totals as the screen', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff);

  const summary = await file(page, () => page.getByRole('button', { name: /Export to Excel/ }).click());
  const [head, ...rows] = summary.rows;
  const get = (r, name) => r[head.indexOf(name)];
  const total = rows.find((r) => get(r, 'Topic') === 'TOTAL');
  expect(['Total Registered', 'Reg Full Attended', 'Reg Partially Attended', 'Reg Absent', 'MV Full Attended', 'MV Absent'].map((n) => get(total, n)))
    .toEqual([5, 2, 1, 2, 2, 1]);

  const complete = await file(page, () => row(page, PAST).getByRole('button', { name: /Excel/ }).click());
  expect(complete.rows[2]).toEqual(expect.arrayContaining(['Total Registered', 3]));
  const table = complete.rows.slice(complete.rows.findIndex((r) => r[0] === '#'));
  expect(table[0].slice(8)).toEqual(['Session 1', 'Session 2', 'Session 3', 'Attendance Summary']);
  expect(table.slice(1).map((r) => [r[2], r[7], ...r.slice(8, 11)])).toEqual([
    ['Asha Mehta', 'Absent', 'A', 'A', 'A'], ['Hetal Desai', 'Partially Attended', 'P', 'A', 'A'], ['Sonal Bafna', 'Full Attended', 'P', 'P', 'P']
  ]);

  await page.getByRole('button', { name: /All Absentees/ }).click();
  await expect(page.locator('#allAbsenteesTableBody tr')).toHaveCount(2);
  const absent = await file(page, () => page.getByRole('button', { name: /Export Absentees/ }).click());
  expect(absent.rows.slice(1).map((r) => [r[1], r[6], r[7]])).toEqual([[PAST, 'Asha Mehta', world.people.asha.phone], [OLDER, 'Asha Mehta', world.people.asha.phone]]);
});

test('all absentees flags the person who missed more than one', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff);
  await page.getByRole('button', { name: /All Absentees/ }).click();
  const rows = page.locator('#allAbsenteesTableBody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Repeat Absent (2 Shibirs)');
  await expect(rows.first().getByRole('link', { name: /WhatsApp/ })).toHaveAttribute('href', `https://wa.me/91${world.people.asha.phone}`);
  const search = page.getByPlaceholder('Search by name, card, topic, mobile...');
  await search.fill('vachan');
  await expect(rows).toHaveCount(1);
  await search.fill('nobody');
  await expect(page.getByText('No absentees match your search.')).toBeVisible();
  await page.locator('#allAbsenteesCloseBtn').click();
  await expect(search).toBeHidden();

  await page.getByRole('button', { name: 'Custom Range' }).click();
  await page.locator('#customStartDate').fill(day(world, -300));
  await page.locator('#customEndDate').fill(day(world, -250));
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('button', { name: /All Absentees/ }).click();
  await expect(page.getByText('No absentees found in this date range.')).toBeVisible();
  await page.locator('#allAbsenteesModal').click({ position: { x: 5, y: 5 } });
  await expect(search).toBeHidden();
});

test('an unused lecture can be removed and put back, an attended one is locked', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff);
  const sessions = page.locator('#sessionManageTableBody tr');
  const regular = async () => (await db("SELECT session_number n FROM shibir_sessions WHERE shibir_id = 50 AND type = 'regular' ORDER BY n")).map((r) => r.n);

  await row(page, OLDER).getByTitle('Manage Regular Sessions').click();
  await expect(sessions).toHaveCount(2);
  await expect(sessions.first()).toContainText('1 attendees');
  await expect(sessions.first()).toContainText('Locked');
  page.answer = false;
  await sessions.nth(1).getByRole('button', { name: /Remove/ }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(await regular()).toEqual([1, 2]);
  await sessions.nth(1).getByRole('button', { name: /Remove/ }).click();
  await saw(page, 'Session 2 removed successfully');
  await expect(sessions).toHaveCount(1);
  expect(await regular()).toEqual([1]);

  const restore = page.getByRole('button', { name: /Restore Default Sessions/ });
  page.answer = false;
  await restore.click();
  expect(await regular()).toEqual([1]);
  await restore.click();
  await saw(page, 'Default sessions restored successfully');
  await expect(sessions).toHaveCount(4);
  expect(await regular()).toEqual([1, 2, 3, 4]);
  await page.locator('#sessionModalCloseBtn').click();
  await row(page, OLDER).getByTitle('Manage Regular Sessions').click();
  await expect(sessions).toHaveCount(4);
  await page.locator('#sessionManageModal').click({ position: { x: 5, y: 5 } });
  await expect(restore).toBeHidden();
  await row(page, OLDER).getByTitle('Manage Regular Sessions').click();
  await page.keyboard.press('Escape');
  await expect(restore).toBeHidden();
});

test('a lecture that got attendance after the list opened cannot be removed', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff);
  await row(page, OLDER).getByTitle('Manage Regular Sessions').click();
  const remove = page.locator('#sessionManageTableBody').getByRole('button', { name: /Remove/ });
  await expect(remove).toBeVisible();
  await db("INSERT INTO shibir_attendance_records (shibir_id, bookingid, cardno, session_number, attended, updatedBy, createdAt, updatedAt) VALUES (50, 'e2e00000-0000-4000-8000-000000000703', ?, 2, 1, 'admin', NOW(), NOW())", [world.people.asha.cardno]);
  await remove.click();
  await saw(page, 'Cannot remove Session 2');
  await expect(remove).toBeEnabled();
  expect(await db('SELECT id FROM shibir_sessions WHERE shibir_id = 50')).toHaveLength(2);
});

test('the read-only role reads the report but cannot touch sessions', async ({ staff, world, db }) => {
  await history(db, world);
  const page = await open(staff, 'adhyayanAdminReadOnly');
  await expect(row(page, PAST)).toBeVisible();
  await expect(page.getByTitle('Manage Regular Sessions')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Restore Default Sessions/ })).toBeHidden();
  await row(page, PAST).locator('.col-full button').click();
  await expect(page.locator('#participantTableBody')).toContainText('Sonal Bafna');
});

test('failures are said out loud everywhere on the report', async ({ staff, world, stack, db }) => {
  await history(db, world);
  const page = await open(staff);
  const cut = (match) => stack.control('POST /network', { mode: 'down', match });
  const up = () => stack.control('POST /network', { mode: 'up' });

  await cut('/participants');
  await row(page, PAST).locator('.col-full button').click();
  await expect(page.getByText('Error loading participants.')).toBeVisible();
  await page.locator('#modalCloseBtn').click();
  await row(page, PAST).getByRole('button', { name: /Excel/ }).click();
  await saw(page, 'Error downloading Excel file');

  await up();
  await row(page, OLDER).getByTitle('Manage Regular Sessions').click();
  const remove = page.locator('#sessionManageTableBody').getByRole('button', { name: /Remove/ });
  await expect(remove).toBeVisible();
  await cut('(DELETE|POST) .*/sessions');
  await remove.click();
  await saw(page, 'Error removing session');
  await page.getByRole('button', { name: /Restore Default Sessions/ }).click();
  await saw(page, 'Error restoring sessions');
  await expect(page.getByRole('button', { name: /Restore Default Sessions/ })).toBeEnabled();
  await page.locator('#sessionModalCloseBtn').click();
  await cut('/sessions');
  await row(page, OLDER).getByTitle('Manage Regular Sessions').click();
  await expect(page.getByText('Failed to load sessions.')).toBeVisible();
  await page.locator('#sessionModalCloseBtn').click();

  await cut('/reports/');
  await page.getByRole('button', { name: /All Absentees/ }).click();
  await expect(page.getByText('Failed to load absentees.')).toBeVisible();
  await page.locator('#allAbsenteesCloseBtn').click();
  await page.getByRole('button', { name: 'Last 6 Months' }).click();
  await expect(page.getByText('Error loading report. Please try again.')).toBeVisible();

  await up();
  await page.evaluate(() => sessionStorage.setItem('token', 'expired'));
  await page.getByRole('button', { name: 'Last 3 Months' }).click();
  await expect(page.locator('#summaryTableBody')).toContainText('Unauthorized');
  await page.getByRole('button', { name: /Export to Excel/ }).click();
  await saw(page, 'Unauthorized');
});
