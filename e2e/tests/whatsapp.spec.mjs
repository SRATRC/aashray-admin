// WhatsApp automation: the connection, who is missing from an event's group, reminders and removals.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, saw } from '../test.mjs';

const PAGE = '/admin/whatsapp/index.html';
const GROUP = '12036300000001@g.us';

// The WhatsApp service tells the backend how it is doing through a file next to it.
const statusFile = (stack) => path.join(path.dirname(stack.log), 'whatsapp_status.json');
const resetFlag = (stack) => path.join(path.dirname(stack.log), 'whatsapp_reset.flag');
const connection = (stack, status, qr) => fs.writeFileSync(statusFile(stack), JSON.stringify({ status, qr, updatedAt: new Date().toISOString() }));

test.beforeEach(async ({ stack, watched }) => {
  fs.rmSync(statusFile(stack), { force: true });
  fs.rmSync(resetFlag(stack), { force: true });
});

const toast = (page, text) => page.locator('.wa-toast').filter({ hasText: text });
const modal = (page) => page.locator('#auditModal');
const counts = (page) => Promise.all(['Matched', 'Missing', 'Extra'].map((n) => page.locator(`#count${n}`).textContent()));
const audit = (page, event) => page.getByRole('row', { name: new RegExp(event) }).getByRole('button', { name: /Audit Reconciliation/ }).click();
const phoneOf = async (db, cardno) => `91${(await db('SELECT mobno FROM card_db WHERE cardno = ?', [cardno]))[0].mobno}`;
const jobs = (db, action) => db('SELECT phone, groupJid FROM wa_group_jobs WHERE action = ? ORDER BY id', [action]);

/** Plays the WhatsApp service: answers the next "who is in this group?" question. */
async function groupHas(db, phones, status = 'success') {
  await expect.poll(async () => (await db("SELECT id FROM wa_group_jobs WHERE action = 'fetch_members' AND status = 'pending'")).length, { message: 'the group was asked for' }).toBeGreaterThan(0);
  await db("UPDATE wa_group_jobs SET status = ?, payload = ? WHERE action = 'fetch_members' AND status = 'pending'", [status, JSON.stringify({ participants: phones.map((p) => `${p}@s.whatsapp.net`) })]);
}

const toMissing = (page) => modal(page).getByRole('button', { name: /Missing from Group/ }).click();
const toExtra = (page) => modal(page).getByRole('button', { name: /Extra in Group/ }).click();

// Hetal and Leela have confirmed places in the Guru Purnima Utsav.
const HETAL = '1000000114';
const LEELA = '1000000103';

test('the page shows whether WhatsApp is linked, with the code to scan, and keeps checking', async ({ staff, stack }) => {
  const page = await staff('officeAdmin', null);
  await page.clock.install();
  await page.goto(stack.panel + PAGE);
  const badge = page.locator('#statusBadge');
  await expect(badge).toHaveText('Disconnected');
  await expect(page.getByText(/Last checked: \d/)).toBeVisible();

  connection(stack, 'qr_ready', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  await page.getByRole('button', { name: 'Refresh Status' }).click();
  await expect(badge).toHaveText('Action Required');
  await expect(page.getByAltText('WhatsApp QR Code')).toHaveAttribute('src', /^data:image/);

  connection(stack, 'connecting');
  await page.clock.fastForward(10_000);
  await expect(badge).toHaveText('Connecting');
  connection(stack, 'connected');
  await page.clock.fastForward(10_000);
  await expect(badge).toHaveText('Connected');
  await expect(page.getByAltText('WhatsApp QR Code')).toBeHidden();

  await stack.control('POST /network', { mode: 'down', match: '/admin/wa/' });
  await page.getByRole('button', { name: 'Refresh Status' }).click();
  await expect(badge).toHaveText('Connection Error');
  await expect(page.getByRole('button', { name: 'Refresh Status' })).toBeEnabled();
});

test('only the super admin can unlink WhatsApp, and only after saying yes', async ({ staff, stack, api }) => {
  connection(stack, 'connected');
  const page = await staff('admin', PAGE);
  await expect(page.locator('#statusBadge')).toHaveText('Connected');
  const reset = page.getByRole('button', { name: 'Reset / Re-link WhatsApp' });
  page.answer = false;
  await reset.click();
  await saw(page, /Reset the current WhatsApp session/);
  expect(fs.existsSync(resetFlag(stack))).toBe(false);

  await stack.control('POST /network', { mode: 'down', match: '/admin/wa/reset' });
  await reset.click();
  await expect(toast(page, 'Reset failed')).toBeVisible();
  await stack.control('POST /network', { mode: 'up' });
  await reset.click();
  await expect(toast(page, 'WhatsApp session reset requested')).toBeVisible();
  await expect(page.locator('#statusBadge')).toHaveText('Connecting');
  expect(fs.existsSync(resetFlag(stack))).toBe(true);

  for (const role of ['officeAdmin', 'utsavAdmin', 'adhyayanAdminReadOnly']) {
    expect((await api('POST', '/admin/wa/reset', {}, role)).status, role).toBe(401);
  }
  const other = await staff('officeAdmin', PAGE);
  await expect(other.locator('#statusBadge')).toHaveText('Connecting');
  await expect(other.getByRole('button', { name: 'Reset / Re-link WhatsApp' })).toBeHidden();
});

test('each role sees its own events, with group and link state, names as plain text', async ({ staff, db }) => {
  await db("UPDATE utsav_db SET name = '<b>Guru</b> & Utsav', whatsapp_group_jid = ?, whatsapp_link = 'https://chat.whatsapp.com/abc' WHERE id = 1", [GROUP]);
  const boss = await staff('admin', PAGE);
  const row = boss.getByRole('row', { name: /<b>Guru<\/b> & Utsav/ });
  await expect(row).toContainText(GROUP);
  await expect(row).toContainText('Link Added (/go/u1)');
  await expect(boss.getByRole('row', { name: /Diwali Utsav/ })).toContainText(/Not Created.*No Link/s);
  await boss.getByRole('button', { name: 'Adhyayan (Shibir)' }).click();
  await expect(boss.getByRole('row', { name: /Atma Siddhi Adhyayan/ })).toBeVisible();
  await expect(boss.locator('#utsavTable')).toBeHidden();
  // coming ones first, soonest on top; finished months last
  const dates = await boss.locator('#shibirTable tbody tr td:nth-child(2)').allTextContents();
  const times = dates.map((d) => Date.parse(d));
  const thisMonth = new Date().setDate(1) - 86_400_000;
  const coming = times.filter((t) => t >= thisMonth);
  expect(times.slice(0, coming.length)).toEqual([...coming].sort((a, b) => a - b));

  const utsav = await staff('utsavAdmin', PAGE);
  await expect(utsav.getByRole('row', { name: /Diwali Utsav/ })).toBeVisible();
  await expect(utsav.getByRole('button', { name: 'Adhyayan (Shibir)' })).toBeHidden();
  const adhyayan = await staff('adhyayanAdmin', PAGE);
  await expect(adhyayan.getByRole('row', { name: /Atma Siddhi Adhyayan/ })).toBeVisible();
  await expect(adhyayan.getByRole('button', { name: 'Utsav Groups' })).toBeHidden();
});

test('the office admin sees the Utsav list', async ({ staff }) => {
  test.fail(true, 'known: the office admin is given the Utsav tab but is refused the list, and sees a dozen blank rows');
  const page = await staff('officeAdmin', PAGE);
  await expect(page.locator('#utsavTable tbody tr').first()).toBeVisible();
  await expect(page.getByRole('row', { name: /Guru Purnima Utsav/ })).toBeVisible({ timeout: 2000 });
});

test('with no events, or when they cannot be read, the tables say so', async ({ staff, stack, db }) => {
  await db('SET FOREIGN_KEY_CHECKS = 0');
  await db('DELETE FROM utsav_db');
  await db('DELETE FROM shibir_db');
  const page = await staff('admin', PAGE);
  await expect(page.getByText('No Utsavs found.')).toBeVisible();
  await page.getByRole('button', { name: 'Adhyayan (Shibir)' }).click();
  await expect(page.getByText('No Shibirs found.')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/fetch' });
  await page.reload();
  await expect(page.getByText('Failed to load Utsav list.')).toBeVisible();
  await page.getByRole('button', { name: 'Adhyayan (Shibir)' }).click();
  await expect(page.getByText('Failed to load Shibir list.')).toBeVisible();
});

test('for an event with no group yet, everyone confirmed is listed as missing', async ({ staff, db }) => {
  await db("UPDATE utsav_booking SET status = 'confirmed' WHERE cardno = '1000000119'");
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await expect.poll(() => counts(page)).toEqual(['0', '3', '0']);
  await toMissing(page);
  await expect(modal(page).getByRole('row', { name: /Hetal Desai/ })).toContainText(`+${await phoneOf(db, HETAL)}`);
  await expect(modal(page).getByText(`O'Neil <b>"Test"</b> & Co`)).toBeVisible();
  await expect(modal(page).getByRole('row', { name: /Bhavin/ })).toHaveCount(0); // not paid yet
  expect(await jobs(db, 'fetch_members')).toEqual([]);
  await modal(page).getByRole('button', { name: '×' }).click();
  await expect(modal(page)).toHaveCSS('opacity', '0');
});

test('with a group, members are sorted into joined, missing and extra, and extras can be removed', async ({ staff, db }) => {
  await db('UPDATE utsav_db SET whatsapp_group_jid = ? WHERE id = 1', [GROUP]);
  const [hetal, dev, stranger] = [await phoneOf(db, HETAL), await phoneOf(db, '1000000102'), '919999999999'];
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await groupHas(db, [hetal, dev, stranger]);
  await expect.poll(() => counts(page)).toEqual(['1', '1', '2']);
  await expect(modal(page).getByText(GROUP)).toBeVisible();
  await expect(modal(page).getByRole('row', { name: /Hetal Desai/ })).toContainText(HETAL);
  await toMissing(page);
  await expect(modal(page).getByRole('row', { name: /Leela Shah/ })).toBeVisible();
  await toExtra(page);
  await expect(modal(page).getByRole('row', { name: /Dev / })).toContainText('1000000102');
  const unknown = modal(page).getByRole('row', { name: /Unknown User/ });
  await expect(unknown).toContainText('Not registered');

  page.answer = false;
  await unknown.getByRole('button', { name: 'Remove' }).click();
  await saw(page, /queue "remove" action for Unknown User \(\+919999999999\)/);
  expect(await jobs(db, 'remove_member')).toEqual([]);
  await unknown.getByRole('button', { name: 'Remove' }).click();
  await expect(toast(page, 'Sync job queued successfully for Unknown User!')).toBeVisible();
  expect(await jobs(db, 'remove_member')).toEqual([{ phone: stranger, groupJid: GROUP }]);

  await groupHas(db, [hetal, dev]); // the page looks again by itself
  await expect.poll(() => counts(page)).toEqual(['1', '1', '1']);
  page.answer = false;
  await modal(page).getByRole('button', { name: /Queue Remove for All Extra/ }).click();
  await saw(page, /REMOVE jobs for all 1 extra members/);
  await modal(page).getByRole('button', { name: /Queue Remove for All Extra/ }).click();
  await expect(toast(page, 'Queued REMOVE jobs for all 1 extra members!')).toBeVisible();
  expect((await jobs(db, 'remove_member')).map((j) => j.phone)).toEqual([stranger, dev]);
  await groupHas(db, [hetal]);
  await expect.poll(() => counts(page)).toEqual(['1', '1', '0']);
  await expect(modal(page).getByRole('button', { name: /Queue Remove for All Extra/ })).toBeHidden();

  await modal(page).getByRole('button', { name: 'Re-Run Audit' }).click();
  await groupHas(db, [hetal, await phoneOf(db, LEELA)]);
  await expect.poll(() => counts(page)).toEqual(['2', '0', '0']);
  await toMissing(page);
  await expect(modal(page).getByText('All confirmed participants have joined!')).toBeVisible();
  await expect(modal(page).getByRole('button', { name: /Send Template Reminder to All/ })).toBeHidden();
  await modal(page).click({ position: { x: 5, y: 5 } }); // outside the window
  await expect(modal(page)).toHaveCSS('opacity', '0');
});

test('a failed check or a failed removal is reported', async ({ staff, stack, db }) => {
  await db('UPDATE utsav_db SET whatsapp_group_jid = ? WHERE id = 1', [GROUP]);
  const page = await staff('utsavAdmin', PAGE);
  await stack.control('POST /network', { mode: 'down', match: '/reconciliation' });
  await audit(page, 'Guru Purnima Utsav');
  await expect(toast(page, 'Audit failed')).toBeVisible();
  await expect(modal(page)).toHaveCSS('opacity', '0');
  await stack.control('POST /network', { mode: 'up' });
  await audit(page, 'Guru Purnima Utsav');
  await groupHas(db, ['919999999999']);
  await toExtra(page);
  await stack.control('POST /network', { mode: 'down', match: '/sync' });
  await modal(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(toast(page, 'Sync failed')).toBeVisible();
  await modal(page).getByRole('button', { name: /Queue Remove for All Extra/ }).click();
  await expect(toast(page, 'Sync failed')).toHaveCount(2);
  expect(await jobs(db, 'remove_member')).toEqual([]);
});

test('the page warns when the group could not be read', async ({ staff, db }) => {
  test.fail(true, 'known: when WhatsApp cannot read the group, everyone is listed as missing with no warning');
  await db('UPDATE utsav_db SET whatsapp_group_jid = ? WHERE id = 1', [GROUP]);
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await groupHas(db, [], 'failed');
  await expect.poll(() => counts(page)).toEqual(['0', '2', '0']);
  await expect(page.getByText(/could not|couldn't|unable/i)).toBeVisible({ timeout: 2000 });
});

test('a reminder to one missing person reaches their phone', async ({ staff, stack, db, sent }) => {
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await toMissing(page);
  const send = modal(page).getByRole('row', { name: /Leela Shah/ }).getByRole('button', { name: /Send Reminder/ });
  page.answer = false;
  await send.click();
  await saw(page, /join reminder to Leela Shah/);
  expect((await sent()).whatsapp).toEqual([]);
  await stack.control('POST /network', { mode: 'down', match: '/send-group-reminder' });
  await send.click();
  await expect(toast(page, 'Error:')).toBeVisible();
  await stack.control('POST /network', { mode: 'up' });
  await send.click();
  await expect(toast(page, 'Reminder sent to Leela Shah!')).toBeVisible();
  const messages = (await sent()).whatsapp;
  expect(messages).toMatchObject([{ to: await phoneOf(db, LEELA), template: 'bn_utv_wg_rem' }]);
  expect(messages[0].text).toContain('Guru Purnima Utsav');
});

test('a reminder to one person is addressed by their name', async ({ staff, sent }) => {
  test.fail(true, 'known: a single reminder greets everyone as "Mumukshu" because the name is looked up by the number with its country code');
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await toMissing(page);
  await modal(page).getByRole('row', { name: /Leela Shah/ }).getByRole('button', { name: /Send Reminder/ }).click();
  await expect(toast(page, 'Reminder sent')).toBeVisible();
  expect((await sent()).whatsapp[0].text).toContain('Leela Shah');
});

test('a reminder to all reaches only those not yet in the group', async ({ staff, db, sent }) => {
  await db('UPDATE utsav_db SET whatsapp_group_jid = ? WHERE id = 1', [GROUP]);
  const hetal = await phoneOf(db, HETAL);
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await groupHas(db, [hetal]);
  await toMissing(page);
  const all = modal(page).getByRole('button', { name: /Send Template Reminder to All Missing/ });
  page.answer = false;
  await all.click();
  await saw(page, /reminder to all 1 un-joined/);
  expect((await sent()).whatsapp).toEqual([]);
  await all.click();
  await groupHas(db, [hetal]); // the backend checks the group again before sending
  await expect(toast(page, 'Reminders dispatched to 1 un-joined members!')).toBeVisible();
  const messages = (await sent()).whatsapp;
  expect(messages).toMatchObject([{ to: await phoneOf(db, LEELA), template: 'bn_utv_wg_rem' }]);
  expect(messages[0].text).toEqual(expect.arrayContaining(['Leela Shah', 'Guru Purnima Utsav']));
});

test('Adhyayan reminders use the Adhyayan message', async ({ staff, db, sent }) => {
  const page = await staff('adhyayanAdmin', PAGE);
  await audit(page, 'Atma Siddhi Adhyayan');
  await toMissing(page);
  await modal(page).getByRole('button', { name: /Send Template Reminder to All Missing/ }).click();
  await expect(toast(page, 'Reminders dispatched to 1')).toBeVisible();
  await modal(page).getByRole('row', { name: /Hetal Desai/ }).getByRole('button', { name: /Send Reminder/ }).click();
  await expect(toast(page, 'Reminder sent to Hetal Desai!')).toBeVisible();
  const to = await phoneOf(db, HETAL);
  expect((await sent()).whatsapp).toMatchObject([{ to, template: 'bn_adh_wg_rem' }, { to, template: 'bn_adh_wg_rem' }]);
});

test('a member who lives abroad gets the reminder on their own number', async ({ staff, db, sent }) => {
  test.fail(true, 'known: group reminders put the Indian code 91 in front of foreign numbers');
  await db("INSERT INTO shibir_booking_db (bookingid, cardno, shibir_id, status, updatedBy, createdAt, updatedAt) VALUES ('wa-sam', '1000000108', 1, 'confirmed', 'USER', NOW(), NOW())");
  const [{ mobno }] = await db("SELECT mobno FROM card_db WHERE cardno = '1000000108'");
  const page = await staff('adhyayanAdmin', PAGE);
  await audit(page, 'Atma Siddhi Adhyayan');
  await toMissing(page);
  await expect(modal(page).getByRole('row', { name: /Sam Jhaveri/ })).toContainText(`+1${mobno}`);
  await modal(page).getByRole('button', { name: /Send Template Reminder to All Missing/ }).click();
  await expect(toast(page, 'Reminders dispatched')).toBeVisible();
  expect((await sent()).whatsapp.map((m) => m.to)).toContain(`1${mobno}`);
});

test('the page does not say a reminder was sent when WhatsApp refused it', async ({ staff, stack }) => {
  test.fail(true, 'known: reminders are reported as sent even when WhatsApp rejects them');
  await stack.control('POST /outside', { whatsapp: 'down' });
  const page = await staff('utsavAdmin', PAGE);
  await audit(page, 'Guru Purnima Utsav');
  await toMissing(page);
  await modal(page).getByRole('row', { name: /Leela Shah/ }).getByRole('button', { name: /Send Reminder/ }).click();
  await expect(page.locator('.wa-toast')).toBeVisible();
  await expect(toast(page, 'Reminder sent')).toHaveCount(0, { timeout: 1000 });
});

test('read-only staff can check a group but cannot send or remove', async ({ staff, db, api, sent }) => {
  await db('UPDATE utsav_db SET whatsapp_group_jid = ? WHERE id = 1', [GROUP]);
  const page = await staff('utsavAdminReadOnly', PAGE);
  await expect(page.getByRole('button', { name: 'Reset / Re-link WhatsApp' })).toBeHidden();
  await audit(page, 'Guru Purnima Utsav');
  await groupHas(db, ['919999999999']);
  await toMissing(page);
  await expect(modal(page).getByRole('row', { name: /Leela Shah/ })).toContainText('Read Only');
  await expect(modal(page).getByRole('button', { name: /Send/ })).toHaveCount(0);
  await toExtra(page);
  await expect(modal(page).getByRole('row', { name: /Unknown User/ })).toContainText('Read Only');
  await expect(modal(page).getByRole('button', { name: /Remove/ })).toHaveCount(0);

  for (const [route, body] of [
    [`/admin/wa/groups/${GROUP}/sync`, { actions: [{ action: 'remove', phone: '919999999999' }] }],
    ['/admin/wa/groups/trigger-create', { type: 'utsav', eventId: 3 }],
    [`/admin/wa/groups/${GROUP}/settings`, { name: 'x' }],
    ['/admin/utsav/send-group-reminder', { utsav_id: 1 }]
  ]) {
    expect((await api('POST', route, body, 'utsavAdminReadOnly')).status, route).toBe(401);
  }
  expect(await db("SELECT id FROM wa_group_jobs WHERE action <> 'fetch_members'")).toEqual([]);
  expect((await sent()).whatsapp).toEqual([]);

  const other = await staff('adhyayanAdminReadOnly', PAGE);
  await expect(other.getByRole('row', { name: /Atma Siddhi Adhyayan/ })).toBeVisible();
});

test('other staff cannot open the page or check a group', async ({ staff, api }) => {
  expect((await api('GET', '/admin/wa/status', undefined, 'roomAdmin')).status).toBe(401);
  expect((await api('GET', `/admin/wa/groups/${GROUP}/reconciliation?event_id=1&type=utsav`, undefined, 'foodAdmin')).status).toBe(401);
  const page = await staff('roomAdmin', PAGE);
  await saw(page, /not authorized/);
  await expect(page).not.toHaveURL(/whatsapp/);
});
