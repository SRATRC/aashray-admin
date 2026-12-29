// The rules room staff set: closing the Research Centre for dates, which building fills first, and longer stays.
import { test, expect, saw } from '../test.mjs';

const day = (world, n) => new Date(Date.parse(world.today) + n * 86400e3).toISOString().slice(0, 10);
const shown = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');

// ---- Block / Unblock RC ----

const rcPage = (staff, stored) => staff('roomAdmin', '/admin/room/blockRC.html', stored);
const closures = (db) => db('SELECT checkin, checkout, comments, status, allow_waitlist FROM blockdates ORDER BY id');
const closureRow = (page, text) => page.getByRole('row').filter({ hasText: text });
async function closeCentre(page, from, to, why, { waitlist = true } = {}) {
  await page.getByLabel('Start Date:').fill(from);
  await page.getByLabel('End Date:').fill(to);
  await page.getByLabel('Comments:').fill(why);
  if (!waitlist) await page.getByLabel('Allow Waitlist Bookings').uncheck();
  await page.getByRole('button', { name: 'Submit' }).click();
}

test('staff close the Research Centre, switch how strict it is, and open it again', async ({ staff, world, db }) => {
  const page = await rcPage(staff);
  await closeCentre(page, day(world, 90), day(world, 92), 'Roof repairs', { waitlist: false });
  await saw(page, 'Blocked RC successfully');
  const row = closureRow(page, 'Roof repairs');
  await expect(row).toContainText(shown(day(world, 90)));
  await expect(row).toContainText(shown(day(world, 92)));
  await expect(row.getByRole('button', { name: /Hard Block/ })).toBeVisible();
  expect((await closures(db)).at(-1)).toEqual({ checkin: day(world, 90), checkout: day(world, 92), comments: 'Roof repairs', status: 'active', allow_waitlist: 0 });

  page.answer = false;
  await row.getByRole('button', { name: /Hard Block/ }).click();
  expect((await closures(db)).at(-1).allow_waitlist).toBe(0);
  await row.getByRole('button', { name: /Hard Block/ }).click();
  await saw(page, 'Switched block mode to Waitlist Allowed');
  await expect(row.getByRole('button', { name: /Waitlist Allowed/ })).toBeVisible();
  expect((await closures(db)).at(-1).allow_waitlist).toBe(1);

  await row.getByRole('link', { name: 'Unblock' }).click();
  await saw(page, 'Unblocked RC successfully');
  await expect(row).toContainText('inactive');
  await expect(row.getByRole('link', { name: 'Unblock' })).toHaveCount(0);
  await expect(row.getByRole('button')).toHaveCount(0);
  expect((await closures(db)).at(-1).status).toBe('inactive');
});

test('dates already closed are refused, and an Utsav closure cannot be made waitlist or strict by hand', async ({ staff, world, db }) => {
  const page = await rcPage(staff);
  await expect(page.locator('#reportTableBody tr')).toHaveCount(2);
  await closeCentre(page, day(world, 61), day(world, 70), 'Overlaps');
  await saw(page, /Already blocked on one or more/);
  await expect(page.locator('#reportTableBody tr')).toHaveCount(2);
  await closureRow(page, world.events.utsav.name).getByRole('button', { name: /Waitlist Allowed/ }).click();
  await saw(page, /Cannot change mode for Utsav auto-blocks/);
  expect((await closures(db)).map((c) => c.allow_waitlist)).toEqual([1, 1]);
});

test('server trouble is reported on the RC closure page, and other roles are refused', async ({ staff, stack, world, db, api }) => {
  const page = await rcPage(staff);
  await expect(page.locator('#reportTableBody tr')).toHaveCount(2);
  await stack.control('POST /network', { mode: 'down', match: '/(block_rc|unblock_rc|toggle_rc)' });
  await closeCentre(page, day(world, 90), day(world, 91), 'Never saved');
  await saw(page, 'An error occurred. Please try again.');
  await expect(page.locator('#reportTableBody tr')).toHaveCount(2);
  for (const act of [() => page.getByRole('link', { name: 'Unblock' }).first().click(), () => page.getByRole('button', { name: /Waitlist Allowed/ }).first().click()]) {
    page.dialogs.length = 0;
    await act();
    await saw(page, 'An error occurred. Please try again.');
  }
  await stack.control('POST /network', { mode: 'down', match: '/rc_block_list' });
  await page.reload();
  await saw(page, 'Error fetching data');
  expect((await closures(db)).map((c) => c.status)).toEqual(['active', 'active']);

  const body = { checkin_date: day(world, 90), checkout_date: day(world, 91), comments: 'x' };
  expect((await api('POST', '/admin/stay/block_rc', body, 'foodAdmin')).status).toBe(401);
  expect((await api('POST', '/admin/stay/block_rc', { ...body, allow_waitlist: 'yes' }, 'roomAdmin')).status).toBe(400);
});

test('a closure whose end date is before its start date is refused', async ({ staff, world, db }) => {
  test.fail(true, 'known: Block RC accepts an end date before the start date and says it was blocked');
  const page = await rcPage(staff);
  await closeCentre(page, day(world, 95), day(world, 90), 'Backwards');
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(0);
  expect((await closures(db)).filter((c) => c.comments === 'Backwards')).toEqual([]);
});

// ---- Room allocation priority ----

const priorityPage = (staff) => staff('roomAdmin', '/admin/room/allocationPriority.html');
const rules = (db) => db('SELECT month, priority_order, updatedBy FROM room_allocation_priorities ORDER BY month');
const ruleRow = (page, name) => page.getByRole('row').filter({ hasText: name });
const order = (page) => page.locator('#priorityList .priority-item-title').allInnerTexts().then((all) => all.map((t) => t.replace(/#\d\s*/, '').trim()));
const stayOf = async (api, db, who, from) => {
  const r = await api('POST', '/admin/stay/bookForMumukshu', { cardno: who.cardno, checkin_date: from, checkout_date: new Date(Date.parse(from) + 86400e3).toISOString().slice(0, 10), room_type: 'nac' }, 'roomAdmin');
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await db('SELECT roomno FROM room_booking WHERE cardno = ? AND checkin = ?', [who.cardno, from]))[0].roomno;
};

test('a rule for one month changes where bookings go, and removing it goes back', async ({ staff, world, db, api }) => {
  const from = day(world, 30);
  const month = Number(from.slice(5, 7));
  const name = new Date(`${from}T00:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const page = await priorityPage(staff);
  await expect(ruleRow(page, 'Global Default').getByRole('button', { name: 'Delete' })).toHaveCount(0);

  await page.getByRole('button', { name: '+ Configure Priority Rule' }).click();
  await page.getByLabel('Target Month / Scope:').selectOption(String(month));
  await page.locator('#priorityList li').filter({ hasText: 'NAG upper' }).locator('select').selectOption({ label: 'Priority 1' });
  expect(await order(page)).toEqual(['NAG upper', 'OAG ground', 'OAG upper', 'NAG ground']);
  await page.getByRole('button', { name: 'Save Priority Order' }).click();
  await saw(page, `Month ${month} updated`);
  await expect(ruleRow(page, name)).toContainText(/NAG upper.*OAG ground.*OAG upper.*NAG ground.*roomAdmin/s);
  expect((await rules(db)).at(-1)).toEqual({ month, priority_order: 'NAG_2nd,OAG_1st,OAG_2nd,NAG_1st', updatedBy: 'roomAdmin' });
  expect(await stayOf(api, db, world.people.dev, from), 'men fill the upper floor of the new building first').toBe('50A');

  // Opening the same month from the Add button says a rule is already there.
  await page.getByRole('button', { name: '+ Configure Priority Rule' }).click();
  await page.getByLabel('Target Month / Scope:').selectOption(String(month));
  await expect(page.getByText(`Edit Priority Rule (${name}) — Rule Exists`)).toBeVisible();
  expect((await order(page))[0]).toBe('NAG upper');
  await page.getByRole('button', { name: 'Cancel' }).click();

  page.answer = false;
  await ruleRow(page, name).getByRole('button', { name: 'Delete' }).click();
  expect(page.dialogs.at(-1)).toContain(`override for ${name}`);
  expect(await rules(db)).toHaveLength(2);
  await ruleRow(page, name).getByRole('button', { name: 'Delete' }).click();
  await saw(page, /removed/i);
  await expect(ruleRow(page, name)).toHaveCount(0);
  expect(await rules(db)).toHaveLength(1);
  expect(await stayOf(api, db, world.people.sam, from), 'back to the old building').toMatch(/^2[12]/);
});

test('staff drag the default order into place and edit it again', async ({ staff, db }) => {
  const page = await priorityPage(staff);
  await ruleRow(page, 'Global Default').getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByText('Edit Priority Rule (Global Default)')).toBeVisible();
  await expect(page.getByLabel('Target Month / Scope:')).toBeDisabled();
  const item = (name) => page.locator('#priorityList li').filter({ hasText: name });
  await item('NAG ground').dragTo(item('OAG ground'));
  expect(await order(page)).toEqual(['NAG ground', 'OAG ground', 'OAG upper', 'NAG upper']);
  await item('OAG upper').dragTo(item('OAG upper'));
  await page.getByRole('button', { name: 'Save Priority Order' }).click();
  await saw(page, 'Global Default updated');
  await expect(ruleRow(page, 'Global Default')).toContainText(/NAG ground.*OAG ground.*OAG upper.*NAG upper/s);
  expect(await rules(db)).toEqual([{ month: null, priority_order: 'NAG_1st,OAG_1st,OAG_2nd,NAG_2nd', updatedBy: 'roomAdmin' }]);

  // With no rule at all, a new one starts from the built-in order.
  await db('DELETE FROM room_allocation_priorities');
  await page.reload();
  await expect(page.getByText('No custom rules set')).toBeVisible();
  await page.getByRole('button', { name: '+ Configure Priority Rule' }).click();
  await expect(page.getByLabel('Target Month / Scope:')).toBeEnabled();
  expect(await order(page)).toEqual(['OAG ground', 'OAG upper', 'NAG ground', 'NAG upper']);
});

test('priority rules that make no sense are refused, and server trouble is shown', async ({ staff, stack, db, api }) => {
  const put = (body, role = 'roomAdmin') => api('PUT', '/admin/stay/allocation_priority', body, role);
  expect((await put({ month: 13, priority_order: 'OAG_1st,OAG_2nd,NAG_1st,NAG_2nd' })).status).toBe(400);
  expect((await put({ month: 2, priority_order: 'OAG_1st,OAG_1st,NAG_1st,NAG_2nd' })).status).toBe(400);
  expect((await put({ month: 2 })).status).toBe(400);
  expect((await put({ month: 2, priority_order: 'OAG_1st,OAG_2nd,NAG_1st,NAG_2nd' }, 'housekeepingAdmin')).status).toBe(401);
  expect((await api('DELETE', '/admin/stay/allocation_priority/7', undefined, 'roomAdmin')).status).toBe(404);

  await db("INSERT INTO room_allocation_priorities (month, priority_order, updatedBy, createdAt, updatedAt) VALUES (3, 'NAG_1st,NAG_2nd,OAG_1st,OAG_2nd', 'admin', NOW(), NOW())");
  const page = await priorityPage(staff);
  await expect(ruleRow(page, 'March')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '(PUT|DELETE) .*allocation_priority' });
  await ruleRow(page, 'March').getByRole('button', { name: 'Delete' }).click();
  await saw(page, 'Error connecting to server');
  await ruleRow(page, 'March').getByRole('button', { name: 'Edit' }).click();
  page.dialogs.length = 0;
  await page.getByRole('button', { name: 'Save Priority Order' }).click();
  await saw(page, 'Error connecting to server');
  await expect(page.getByRole('button', { name: 'Save Priority Order' })).toBeEnabled();
  expect(await rules(db)).toHaveLength(2);

  await stack.control('POST /network', { mode: 'down', match: '/allocation_priority' });
  await page.reload();
  await expect(page.getByText('Error fetching priority rules.')).toBeVisible();
});

test('a colleague removing the same rule first is reported, and an expired sign-in shows no rules', async ({ staff, db }) => {
  await db("INSERT INTO room_allocation_priorities (month, priority_order, updatedBy, createdAt, updatedAt) VALUES (4, 'NAG_1st,NAG_2nd,OAG_1st,OAG_2nd', 'admin', NOW(), NOW())");
  const page = await priorityPage(staff);
  await expect(ruleRow(page, 'April')).toBeVisible();
  await db('DELETE FROM room_allocation_priorities WHERE month = 4');
  await ruleRow(page, 'April').getByRole('button', { name: 'Delete' }).click();
  await saw(page, /rule not found/);
  await ruleRow(page, 'Global Default').getByRole('button', { name: 'Edit' }).click();
  await page.evaluate(() => sessionStorage.setItem('token', 'expired'));
  await page.getByRole('button', { name: 'Save Priority Order' }).click();
  await saw(page, 'Unauthorized');
  await page.reload();
  await expect(page.getByText('Failed to load priority rules.')).toBeVisible();
});

// ---- Longer stays ----

const staysPage = (staff) => staff('roomAdmin', '/admin/room/longerStays.html');
const listed = (db) => db('SELECT cardno, is_permanent, valid_from, valid_to, reason, updatedBy FROM room_booking_exemptions ORDER BY id');
const stayRow = (page, text) => page.locator('#stayList tr').filter({ hasText: text });
const addStay = async (page, person, { from, to, reason = '', always } = {}) => {
  await page.getByLabel('Mobile Number:').fill(person.phone);
  if (always) await page.getByLabel('Always allowed').check();
  else {
    await page.getByLabel('First night:').fill(from);
    await page.getByLabel('Last night:').fill(to);
  }
  await page.getByLabel('Reason (optional):').fill(reason);
  await page.getByRole('button', { name: 'Add' }).click();
};

test('a member allowed a longer stay is no longer warned about the night limit', async ({ staff, world, db, api }) => {
  const { raj, tricky } = world.people;
  const page = await staysPage(staff);
  await expect(page.getByText('No members yet')).toBeVisible();
  const book = (from) => api('POST', '/admin/stay/bookForMumukshu', { cardno: raj.cardno, checkin_date: day(world, from), checkout_date: day(world, from + 3), room_type: 'nac' }, 'roomAdmin');
  expect((await book(2)).body.warning, 'Raj is over the limit before being listed').toBeTruthy();

  await addStay(page, raj, { from: day(world, 0), to: day(world, 40), reason: 'Seva' });
  await expect(stayRow(page, raj.name)).toContainText(`${shown(day(world, 0))} to ${shown(day(world, 40))}`);
  await expect(stayRow(page, raj.name)).toContainText(/Seva.*roomAdmin/s);
  await expect(page.getByLabel('Mobile Number:')).toHaveValue('');
  expect(await listed(db)).toEqual([{ cardno: raj.cardno, is_permanent: 0, valid_from: day(world, 0), valid_to: day(world, 40), reason: 'Seva', updatedBy: 'roomAdmin' }]);
  expect((await book(8)).body.warning).toBeUndefined();

  await addStay(page, tricky, { always: true, reason: '<img src=x> "quoted"' });
  await expect(stayRow(page, tricky.name)).toContainText('Always');
  await expect(stayRow(page, tricky.name)).toContainText('<img src=x> "quoted"');
  await expect(page.locator('#stayList img, #stayList b')).toHaveCount(0);
});

test('unknown numbers, dates the wrong way round and a second identical entry are refused', async ({ staff, world, db }) => {
  const page = await staysPage(staff);
  await addStay(page, { phone: '5999999999' }, { from: day(world, 0), to: day(world, 5) });
  await saw(page, /not found/i);
  await expect(page.getByLabel('Mobile Number:')).toHaveValue('5999999999');
  await addStay(page, world.people.raj, { from: day(world, 5), to: day(world, 0) });
  await saw(page, 'The end date must be after the start date');
  expect(await listed(db)).toEqual([]);

  // Two quick presses add the member once.
  await page.getByLabel('Last night:').fill(day(world, 9));
  await page.getByRole('button', { name: 'Add' }).dblclick();
  await expect(stayRow(page, world.people.raj.name)).toHaveCount(1);
  await addStay(page, world.people.raj, { from: day(world, 5), to: day(world, 9) });
  await saw(page, 'This member is already on the list');
  expect(await listed(db)).toHaveLength(1);
});

test('staff edit and remove an entry, and are told when a colleague removed it first', async ({ staff, world, db, api }) => {
  const { asha, dev } = world.people;
  for (const p of [asha, dev]) {
    expect((await api('POST', '/admin/stay/exemptions', { mobno: p.phone, is_permanent: true }, 'roomAdmin')).status).toBe(201);
  }
  const page = await staysPage(staff);
  await stayRow(page, asha.name).getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Mobile Number:')).toHaveValue(asha.phone);
  await expect(page.getByLabel('Mobile Number:')).toBeDisabled();
  await expect(page.getByLabel('First night:')).toBeHidden();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Mobile Number:')).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Add' })).toBeVisible();

  await stayRow(page, asha.name).getByRole('link', { name: 'Edit' }).click();
  await page.getByLabel('Always allowed').uncheck();
  await page.getByLabel('First night:').fill(day(world, 1));
  await page.getByLabel('Last night:').fill(day(world, 4));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(stayRow(page, asha.name)).toContainText(shown(day(world, 4)));
  expect((await listed(db))[0]).toMatchObject({ is_permanent: 0, valid_from: day(world, 1), valid_to: day(world, 4) });

  page.answer = false;
  await stayRow(page, asha.name).getByRole('link', { name: 'Remove' }).click();
  expect(page.dialogs.at(-1)).toBe(`Remove ${asha.name}?`);
  expect(await listed(db)).toHaveLength(2);
  await stayRow(page, asha.name).getByRole('link', { name: 'Remove' }).click();
  await expect(stayRow(page, asha.name)).toHaveCount(0);
  expect((await listed(db)).map((r) => r.cardno)).toEqual([dev.cardno]);

  await db('DELETE FROM room_booking_exemptions');
  await stayRow(page, dev.name).getByRole('link', { name: 'Remove' }).click();
  await saw(page, 'This member is no longer on the list');
});

test('the longer stays list says why it could not load, and other roles cannot add to it', async ({ staff, stack, world, db, api }) => {
  expect((await api('POST', '/admin/stay/exemptions', { mobno: world.people.raj.phone, is_permanent: true }, 'foodAdmin')).status).toBe(401);
  await stack.control('POST /network', { mode: 'down', match: '/exemptions' });
  const page = await staysPage(staff);
  await saw(page, /failed to fetch/i);
  expect(await listed(db)).toEqual([]);
});
