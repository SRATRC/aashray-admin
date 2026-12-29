// Maintenance: the three department queues and updating a request until it is closed.
import { test, expect, saw } from '../test.mjs';

const QUEUE = '/admin/maintenance/maintenance.html?department=';
const rows = (page) => page.locator('#maintenanceTable tbody tr');
const row = (page, text) => rows(page).filter({ hasText: text });
const cells = async (page, text) => (await row(page, text).locator('td').allInnerTexts()).map((t) => t.trim());
const saved = async (db, id) => (await db('SELECT status, comments FROM maintenance_db WHERE bookingid = ?', [id]))[0];
const told = async (sent, template) => (await sent()).whatsapp.filter((m) => m.template === template);

/** A member files a request from the app. */
async function ask(api, db, world, work, who = 'vikram', department = 'Electrical') {
  const made = await api('POST', `/maintenance/request?cardno=${world.people[who].cardno}`, { department, work_detail: work, area_of_work: 'Room 21A' });
  expect(made.status).toBe(201);
  return (await db('SELECT bookingid FROM maintenance_db WHERE work_detail = ?', [work]))[0].bookingid;
}

async function queue(staff, department, role = `${department}Admin`) {
  const page = await staff(role, QUEUE + department);
  await expect(rows(page).first()).not.toHaveText('Loading...');
  return page;
}

const openRequest = async (page, text) => {
  await row(page, text).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Update Maintenance Request' })).toBeVisible();
};

async function update(page, comment, status) {
  await page.getByLabel('Comments').fill(comment);
  if (status) await page.getByLabel('Status').selectOption(status);
  await page.getByRole('button', { name: 'Submit' }).click();
}

test('a member request reaches its queue, staff note it and close it, and the member is told once', async ({ staff, api, db, sent, world }) => {
  const page = await queue(staff, 'electrical');
  await db("UPDATE maintenance_db SET createdAt = createdAt - INTERVAL 1 DAY");
  const id = await ask(api, db, world, 'Fan makes noise');
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText('Fan makes noise');
  expect(await cells(page, 'Fan makes noise')).toEqual([
    '1', world.people.vikram.name, world.people.vikram.phone, expect.any(String), 'Electrical', 'Room 21A', 'Fan makes noise', '', '-', 'open'
  ]);

  await openRequest(page, 'Fan makes noise');
  await expect(page.getByLabel('Issued To')).toHaveValue(world.people.vikram.name);
  await expect(page.getByLabel('Department')).toHaveValue('Electrical');
  await expect(page.getByLabel('Status')).toHaveValue('open');
  await update(page, 'Electrician & ladder booked');
  await expect(row(page, 'Fan makes noise')).toContainText('Electrician & ladder booked');
  expect(await saved(db, id)).toEqual({ status: 'open', comments: 'Electrician & ladder booked' });
  expect(await told(sent, 'maintenance_request_closed')).toEqual([]);

  await openRequest(page, 'Fan makes noise');
  await expect(page.getByLabel('Comments')).toHaveValue('Electrician & ladder booked');
  await update(page, 'Capacitor replaced', 'Closed');
  await expect(row(page, 'Fan makes noise').getByRole('link')).toHaveText('closed');
  await expect(rows(page).last()).toContainText('Fan makes noise');
  expect((await cells(page, 'Fan makes noise'))[8]).not.toBe('-');
  expect(await saved(db, id)).toEqual({ status: 'closed', comments: 'Capacitor replaced' });
  await expect.poll(async () => (await told(sent, 'maintenance_request_closed')).map((m) => m.to)).toEqual([expect.stringContaining(world.people.vikram.phone)]);

  await openRequest(page, 'Fan makes noise');
  await update(page, 'Checked again');
  await expect(row(page, 'Fan makes noise')).toContainText('Checked again');
  expect(await told(sent, 'maintenance_request_closed')).toHaveLength(1);
});

test('the menu leads to each queue, and only housekeeping gets the cleaning buttons', async ({ staff, db }) => {
  const page = await staff('admin', '/admin/maintenance/index.html');
  const buttons = page.getByRole('link', { name: /Deep Cleaning Tracker|Extra Bedding Requirement/ });
  for (const [link, heading, count] of [['Electrical Requests', 'Electrical Management', 0], ['Housekeeping Requests', 'Housekeeping Management', 2], ['Maintenance Requests', 'Maintenance Management', 0]]) {
    await page.getByRole('link', { name: link }).click();
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await expect(rows(page)).toHaveCount(1);
    await expect(buttons).toHaveCount(count);
    await page.goBack();
  }
  await db("DELETE FROM maintenance_db WHERE department = 'electrical'");
  await page.getByRole('link', { name: 'Electrical Requests' }).click();
  await expect(page.getByText('No electrical requests found.')).toBeVisible();

  const other = await queue(staff, 'housekeeping', 'maintenanceAdmin');
  await expect(rows(other)).toHaveCount(1);
  await expect(other.getByRole('link', { name: 'Deep Cleaning Tracker' })).toBeHidden();
});

test('staff search and sort a long queue', async ({ staff, api, db, world, stack }) => {
  await stack.control('POST /reset');
  await ask(api, db, world, 'Loose switch', 'vikram');
  await ask(api, db, world, 'Broken socket', 'vikram');
  const page = await queue(staff, 'electrical');
  await expect(rows(page)).toHaveCount(3);
  const work = async () => (await rows(page).locator('td:nth-child(7)').allInnerTexts()).map((t) => t.trim());
  await page.getByRole('columnheader', { name: 'Work Detail' }).click();
  await expect.poll(work).toEqual([...(await work())].sort((a, b) => a.localeCompare(b)));
  await page.getByPlaceholder('Search...').fill('socket');
  await expect(rows(page).filter({ visible: true })).toHaveCount(1);
  await expect(row(page, 'Broken socket')).toBeVisible();
});

test('a note is required, and failed saves are reported and change nothing', async ({ staff, stack, db, world }) => {
  const page = await queue(staff, 'electrical');
  await openRequest(page, 'Fan is not working');
  await update(page, '', 'Closed');
  await expect(page.getByLabel('Comments')).toBeFocused();
  expect((await saved(db, world.bookings.electrical)).status).toBe('open');

  await stack.control('POST /network', { mode: 'down', match: '/maintenance/update' });
  await update(page, 'Done', 'Closed');
  await saw(page, /An error occurred while updating the request/);
  await stack.control('POST /network', { mode: 'up' });
  expect((await saved(db, world.bookings.electrical)).status).toBe('open');

  await db('DELETE FROM maintenance_db WHERE bookingid = ?', [world.bookings.electrical]);
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, /Update failed: Maintenance request not found/);
});

test('other staff and expired sign-ins cannot change a request', async ({ staff, stack, api, db, world }) => {
  await stack.control('POST /reset');
  const change = { bookingid: world.bookings.electrical, status: 'closed', comments: 'x' };
  expect((await api('PUT', '/admin/maintenance/update', change, 'roomAdmin')).status).toBe(401);
  expect((await api('PUT', '/admin/maintenance/update', change)).status).toBe(401);
  expect((await api('PUT', '/admin/maintenance/update', { status: 'closed' }, 'electricalAdmin')).status).toBe(400);

  const page = await staff('roomAdmin', `${QUEUE}electrical`);
  await expect(page).toHaveURL(/adminhome/);
  const old = await staff('electricalAdmin', null, { token: 'expired' });
  await old.goto(`${stack.panel}/admin/maintenance/updateRequest.html?bookingid=${world.bookings.electrical}&department=electrical&status=open&comments=x`);
  await old.getByRole('button', { name: 'Submit' }).click();
  await saw(old, /Update failed/);
  expect((await saved(db, world.bookings.electrical)).status).toBe('open');
});

test('staff can see and keep a request that is in progress', async ({ staff }) => {
  test.fail(true, 'known: the update page offers only Open and Closed, so staff cannot mark or keep a request as in progress');
  const page = await queue(staff, 'maintenance');
  await openRequest(page, 'in progress');
  await expect(page.getByLabel('Status')).toHaveValue('in progress', { timeout: 2000 });
});

test('saving a note does not reopen a request a colleague has just closed', async ({ staff, api, db, world }) => {
  test.fail(true, 'known: saving from a page opened earlier reopens a request a colleague already closed');
  const page = await queue(staff, 'electrical');
  await openRequest(page, 'Fan is not working');
  await api('PUT', '/admin/maintenance/update', { bookingid: world.bookings.electrical, status: 'closed', comments: 'Fixed' }, 'admin');
  await update(page, 'Called the member');
  await expect(rows(page).first()).not.toHaveText('Loading...');
  expect((await saved(db, world.bookings.electrical)).status).toBe('closed');
});

for (const [what, message, break_] of [
  ['the sign-in has expired', /sign|log ?in|token|session|expired|unauthori/i, null],
  ['the server is down', /error|could not|unable|failed/i, { mode: 'down', match: '/maintenance/fetch' }]
]) {
  test(`staff are told the queue did not load when ${what}`, async ({ staff, stack }) => {
    test.fail(true, 'known: a queue that fails to load looks empty or stays on Loading, with no error');
    if (break_) await stack.control('POST /network', break_);
    const page = await staff('electricalAdmin', null, break_ ? {} : { token: 'expired' });
    await page.goto(`${stack.panel}${QUEUE}electrical`);
    await expect(page.locator('body')).toContainText(message, { useInnerText: true, timeout: 3000 });
  });
}

test('after saving, staff are back on their own department queue', async ({ staff, world }) => {
  test.fail(true, 'known: after updating a request the queue comes back headed All Requests instead of the department');
  const page = await queue(staff, 'electrical');
  await openRequest(page, 'Fan is not working');
  await update(page, 'Seen');
  await expect(rows(page).first()).toContainText('Seen');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Electrical Management', { timeout: 2000 });
});
