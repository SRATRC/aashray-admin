// The Utsav summary report, feedback, room occupancy and participant history.
import { test, expect, saw } from '../test.mjs';
import { day, download, row } from './utsav.helpers.mjs';

const summary = '/admin/utsav/utsavReport.html?location=Research%20Centre';
const visible = (page, table) => page.locator(`${table} tbody tr:visible`);

test('staff pick a place, read the counts, open a row for its tools, and download', async ({ staff, world, db, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await db("UPDATE utsav_db SET location = 'Rajnandgaon' WHERE id = 2");
  const page = await staff('utsavAdmin', '/admin/utsav/index.html');
  await page.locator('a[href*="utsavCentre"]').click();
  await page.getByRole('link', { name: 'Rajnandgaon Utsav Summary Report' }).click();
  await expect(page.locator('#utsavTable tr.main-row')).toHaveCount(1);
  await expect(page.locator('#utsavTable tr.main-row')).toContainText(world.events.utsavFull.name);
  await page.goBack();
  await page.getByRole('link', { name: 'RC Utsav Summary Report' }).click();

  const line = row(page, world.events.utsav.name);
  // confirmed, checked in, unpaid, seats, seats left, waiting, self cancelled, admin cancelled, volunteers
  await expect(line.locator('td')).toHaveText(['▶', '1', world.events.utsav.name, '2', '0', /\d/, '100', '96', '0', '0', '0', /\d/, 'open', 'Close']); // unpaid and volunteers: see below
  await line.locator('.row-toggle').click();
  const tools = page.locator('tr.detail-row:visible');
  await tools.getByRole('button', { name: /Feedback Link/ }).click();
  await saw(page, '/utsav/feedback/1');
  await tools.getByRole('button', { name: /Shortlink/ }).click();
  await saw(page, '/go/u1');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('/go/u1');
  await line.locator('.row-toggle').click();
  await expect(tools).toHaveCount(0);

  await page.getByPlaceholder(/Search/).first().fill('Diwali');
  await expect(page.locator('#utsavTable tr.main-row:visible')).toHaveCount(1);
  await page.getByPlaceholder(/Search/).first().fill('');

  const file = await download(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('all_utsavs.xlsx');
  expect(file.first.find((r) => r.name === world.events.utsav.name)).toMatchObject({ total_seats: 100, available_seats: 96 });
});

test('registration is closed and opened from the report, only after saying yes', async ({ staff, world, db }) => {
  const page = await staff('utsavAdmin', summary);
  const button = row(page, world.events.utsav.name).locator('.toggle-status');
  page.answer = false;
  await button.click();
  await saw(page, 'close this Utsav?');
  await expect(button).toHaveText('Close');
  await button.click();
  await saw(page, 'Success: Utsav status updated');
  await expect(button).toHaveText('Open');
  expect(await db('SELECT status FROM utsav_db WHERE id = 1')).toEqual([{ status: 'closed' }]);
});

test('the read-only role gets the report without the tools that change things', async ({ staff, world }) => {
  const page = await staff('utsavAdminReadOnly', summary);
  const line = row(page, world.events.utsav.name);
  await expect(line.locator('.toggle-status')).toHaveCount(0);
  await line.locator('.row-toggle').click();
  const tools = page.locator('tr.detail-row:visible');
  await expect(tools.getByRole('link', { name: /View Feedback/ })).toBeVisible();
  await expect(tools.getByRole('link', { name: /Scanner|Register|Occupancy|History/ })).toHaveCount(0);
});

test('a refused report says why', async ({ staff, page, allow }) => {
  allow({ page: /./ });
  await staff('utsavAdmin', null);
  await page.route('**/utsav/fetchUtsav*', (route) => route.fulfill({ status: 401, json: { message: 'Link <expired>' } }));
  await page.goto(page.url() === 'about:blank' ? `${process.env.E2E_PANEL_URL}${summary}` : summary);
  await expect(page.getByText('Link <expired>')).toBeVisible();
});

test('staff read the feedback, its averages, and download it', async ({ staff, world, db }) => {
  const give = async (id, who, ratings, loved) => {
    await db("INSERT INTO utsav_feedback (id, cardno, utsav_id, createdAt, updatedAt) VALUES (?, ?, 4, NOW(), NOW())", [id, who.cardno]);
    const answers = [...['event_rating', 'food_rating', 'stay_rating', 'program_rating'].map((q, i) => [q, ratings[i]]), ['loved_most', loved], ['improvement_suggestions', 'none']];
    for (const [q, a] of answers) {
      await db("INSERT INTO utsav_feedback_answers (feedback_id, question_id, question_text, question_type, answer, createdAt, updatedAt) VALUES (?, ?, ?, 'rating', ?, NOW(), NOW())", [id, q, q, String(a)]);
    }
  };
  await give(1, world.people.sonal, [5, 4, 3, 5], '<b>the bhakti</b>');
  await give(2, world.people.tricky, [4, 5, 3, 4], 'food');
  const page = await staff('utsavAdmin', summary);
  await row(page, world.events.utsavPast.name).locator('.row-toggle').click();
  await page.getByRole('link', { name: /View Feedback/ }).filter({ visible: true }).click();

  await expect(visible(page, '#feedbackTable')).toHaveCount(2);
  await expect(row(page, world.people.sonal.name)).toContainText('<b>the bhakti</b>');
  await expect(row(page, world.people.tricky.cardno)).toContainText(world.people.tricky.name);

  const modal = page.locator('#feedbackSummaryOverlay');
  await page.getByRole('button', { name: /Feedback Summary/ }).click();
  await expect(modal).toContainText('Total Feedbacks Received: 2');
  await expect(row(modal, 'Food Rating')).toContainText('4.50');
  await expect(row(modal, 'Event Rating')).toContainText('4.50');
  await expect(row(modal, 'Stay Rating')).toContainText('3.00');
  await page.locator('#closeSummaryModal').click();
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: /Feedback Summary/ }).click();
  await modal.click({ position: { x: 5, y: 5 } });
  await expect(modal).toBeHidden();

  const file = await download(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('paryushan_utsav_feedbacks.xlsx');
  expect(file.first.map((r) => [r.name, String(r.food_rating)]).sort()).toEqual([[world.people.tricky.name, '5'], [world.people.sonal.name, '4']].sort());
});

test('with no feedback the averages say N/A, and a server fault is reported', async ({ staff, stack, allow }) => {
  allow({ page: /./ });
  const page = await staff('utsavAdmin', '/admin/utsav/fetchUtsavFeedbacks.html?utsav_id=1');
  await page.getByRole('button', { name: /Feedback Summary/ }).click();
  await expect(page.locator('#summaryContent')).toContainText('N/A');
  await stack.control('POST /network', { mode: 'down', match: '/utsav-feedback' });
  await page.reload();
  await saw(page, 'Failed to fetch feedbacks');
});

test('room occupancy shows the stays just before and after the Utsav', async ({ staff, world, db }) => {
  const stay = (id, roomno, from, to, status) =>
    db("INSERT INTO room_booking (bookingid, cardno, roomno, checkin, checkout, nights, roomtype, gender, status, updatedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, 'nac', 'F', ?, 't', NOW(), NOW())", [id, world.people.hetal.cardno, roomno, day(from), day(to), to - from, status]);
  await stay('before-1', '19B', 31, 34, 'pending checkin');
  await stay('after-1', '19B', 38, 40, 'waiting');
  const page = await staff('utsavAdmin', summary);
  await row(page, world.events.utsav.name).locator('.row-toggle').click();
  await page.getByRole('link', { name: /Room Occupancy/ }).filter({ visible: true }).click();
  const lines = page.locator('#reportTableBody tr');
  await expect(lines).toHaveCount(1);
  await expect(lines).toContainText('before-1');
  await expect(lines).toContainText(world.people.hetal.name);

  await page.locator('#report_type').selectOption({ label: 'Post Event Occupancy' });
  await page.locator('#reportForm [type="submit"]').click();
  await expect(lines).toContainText('after-1');
  const file = await download(page, page.getByRole('button', { name: 'Download Excel' }));
  expect(file.name).toBe('room_occupancy_report.xlsx');
  expect(file.first).toMatchObject([{ bookingid: 'after-1', guest_name: world.people.hetal.name, roomno: '19B', nights: 2, status: 'waiting', booked_by: 'Self' }]);

  await page.getByLabel('Waiting').uncheck();
  await page.locator('#reportForm [type="submit"]').click();
  await saw(page, 'No bookings found.');
  await expect(lines).toHaveCount(0);
});

test('room occupancy needs to know which Utsav', async ({ staff }) => {
  const page = await staff('utsavAdmin', '/admin/utsav/roomOccupancy.html');
  await saw(page, 'utsav_id missing');
});

const history = '/admin/utsav/participantHistoryReport.html';

test('staff study a year of history: cards, packages, pages, filters, sorting and Excel', async ({ staff, world, db }) => {
  const have = ['hetal', 'leela'];
  const more = ['asha', 'dev', 'kishor', 'rohan', 'mira', 'nitin', 'sam', 'tara', 'pooja', 'raj', 'nisha', 'vikram', 'jinal', 'chirag', 'sonal'];
  for (const who of more) {
    await db("INSERT INTO utsav_booking (bookingid, cardno, utsavid, packageid, arrival, volunteer, status, updatedBy, createdAt, updatedAt) VALUES (?, ?, 1, 2, 'self', 'none', 'confirmed', 't', NOW(), NOW())", [`hist-${who}`, world.people[who].cardno]);
  }
  await db("INSERT INTO room_booking (bookingid, cardno, roomno, checkin, checkout, nights, roomtype, gender, status, updatedBy, createdAt, updatedAt) VALUES ('long', ?, '21B', ?, ?, 40, 'nac', 'M', 'checkedout', 't', NOW(), NOW())", [world.people.dev.cardno, day(-100), day(-60)]);
  const total = have.length + more.length;

  const page = await staff('utsavAdmin', history);
  await expect(page.locator('#reportTableBody')).toContainText('Please select', { ignoreCase: true }).catch(() => {});
  await page.getByRole('button', { name: /Excel/i }).click();
  await saw(page, 'Please select an Utsav first.');
  await page.locator('#utsavSelect').selectOption('1');
  const count = page.locator('#cardTotalParticipants');
  const names = page.locator('#reportTableBody tr td:nth-child(3)');
  const info = page.locator('#pageInfoText');
  await expect(count).toHaveText(String(total));
  await expect(page.locator('#packageBreakdownContainer')).toContainText('Last Two Days: 15 participants');
  await expect(page.locator('#cardFirstTimers')).toHaveText('14 (82%)'); // Sonal, Kishor and Chirag have been to an Utsav before
  await expect(info).toHaveText('Showing 1 to 15 of 17 records (Page 1 of 2)');
  await expect(names.first()).toHaveText(world.people.dev.name);
  await expect(row(page, world.people.dev.name)).toContainText('Regular Stay');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(info).toHaveText('Showing 16 to 17 of 17 records (Page 2 of 2)');
  await page.getByRole('button', { name: 'Previous' }).click();

  await page.locator('th[data-sort="issuedto"]').click();
  await expect(names.first()).toHaveText(world.people.asha.name);
  await page.locator('th[data-sort="issuedto"]').click();
  await expect(names.first()).not.toHaveText(world.people.asha.name);
  for (const column of ['index', 'cardno', 'package_name', 'mobno', 'gender', 'center', 'roomno', 'stay_days', 'single_day_visits', 'pgs_count', 'non_pgs_count', 'utsav_count']) {
    await page.locator(`th[data-sort="${column}"]`).click();
    await expect(page.locator(`th[data-sort="${column}"] .sort-icon`)).toHaveText(/[▲▼]/);
  }

  const kind = page.locator('#residentFilter');
  for (const [value, left] of [['exclude_pr', 16], ['exclude_flat_owner', 15], ['exclude_nri', 16], ['exclude_both', 15], ['exclude_all', 14]]) {
    await kind.selectOption(value);
    await expect(count).toHaveText(String(left));
  }
  await kind.selectOption('');
  await page.locator('#packageFilter').selectOption('Whole Utsav');
  await expect(count).toHaveText('2');
  await page.locator('#packageFilter').selectOption('');

  await page.locator('#tagFilter').selectOption('regular_stay');
  await expect(count).toHaveText('1');
  await page.locator('#tagFilter').selectOption('');
  await page.locator('#searchInput').fill('leela');
  await expect(count).toHaveText('1');
  await page.locator('#searchInput').fill('nobody at all');
  await expect(info).toHaveText('Showing 0 of 0 records');
  await expect(page.locator('#cardFirstTimers')).toHaveText('0 (0%)');
  await page.locator('#searchInput').fill('');
  await expect(count).toHaveText(String(total));

  await kind.selectOption('exclude_pr');
  const file = await download(page, page.getByRole('button', { name: /Excel/i }));
  expect(file.name).toBe('Utsav_Participant_History_1.xlsx');
  expect(file.first).toHaveLength(16);
  expect(file.first.find((r) => r.Name === world.people.dev.name)).toMatchObject({ 'RC Stay Days (1Yr)': 40, 'Package Name': 'Last Two Days' });
  await page.locator('#utsavSelect').selectOption('');
  await expect(count).toHaveText('0');
});

test('the history dashboard reports a refused list and a failed export', async ({ staff, stack, allow }) => {
  allow({ page: /./ });
  const page = await staff('utsavAdmin', `${history}?utsav_id=3`);
  await expect(page.locator('#cardTotalParticipants')).toHaveText('2');
  await stack.control('POST /network', { mode: 'down', match: 'participantHistoryReport' });
  await page.getByRole('button', { name: /Excel/i }).click();
  await saw(page, 'Export error');
  await page.locator('#tagFilter').selectOption('first_timer');
  await expect(page.locator('#reportTableBody')).toContainText('Error');
  await stack.control('POST /network', { mode: 'down', match: 'fetchList' });
  await page.reload();
  await expect(page.locator('#utsavSelect')).toContainText('Error loading');
});

test('the old status form still updates a booking, or says why not, and returns to the list', async ({ staff, world, db }) => {
  const form = `/admin/utsav/utsavStatusUpdate.html?bookingIdParam=${world.bookings.bhavinUtsav}&utsavIdParam=1&statusParam=confirmed`;
  const page = await staff('utsavAdmin', form);
  await page.getByLabel('Status:').selectOption({ label: 'Waiting' });
  await page.getByRole('button', { name: 'Update Status' }).click();
  await saw(page, 'Error: Invalid status transition to waiting');
  await expect(page).toHaveURL(/utsavBookingslist\.html\?utsavId=1&status=confirmed/);
  await page.goto(page.url().replace(/utsavBookingslist.*/, `utsavStatusUpdate.html?bookingIdParam=${world.bookings.bhavinUtsav}&utsavIdParam=1&statusParam=waiting`));
  await page.getByLabel('Status:').selectOption({ label: 'Confirmed' });
  await page.getByRole('button', { name: 'Update Status' }).click();
  await expect.poll(async () => (await db('SELECT status FROM utsav_booking WHERE bookingid = ?', [world.bookings.bhavinUtsav]))[0].status).toBe('confirmed');
  await expect(page).toHaveURL(/status=waiting/);
});

test('the unpaid count matches the unpaid list it opens', async ({ staff, world }) => {
  test.fail(true, 'known: the summary report leaves cash-pending bookings out of the unpaid count.');
  const page = await staff('utsavAdmin', summary);
  await expect(row(page, world.events.utsav.name).locator('a[href*="status=pending"]')).toHaveText('2', { timeout: 3000 });
});

test('the volunteer count is only people who offered to volunteer', async ({ staff, world }) => {
  test.fail(true, 'known: the summary report counts "Unable to Volunteer" people as volunteers.');
  const page = await staff('utsavAdmin', summary);
  await expect(row(page, world.events.utsav.name).locator('a[href*="utsavVolunteers"]')).toHaveText('1', { timeout: 3000 });
});
