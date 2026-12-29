// AVT card and photo lookup, and what the Smilestones role may not do. Smilestones meal booking itself is in food-booking.spec.
import { test, expect } from '../test.mjs';

const AVT = '/admin/avt/index.html';
const table = (page) => page.locator('#data-list');
const names = (page) => page.locator('#data-list tbody td:first-child');
const search = (page, text) => page.getByLabel('Search by name:').fill(text);
const PHOTO = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';

test('AVT staff find members by part of a name, in any case', async ({ staff, world }) => {
  const { vikram } = world.people;
  const page = await staff('avtAdmin', AVT);
  await expect(table(page)).toBeHidden();
  await search(page, 'VIKRAM SAV');
  await expect(names(page)).toHaveText([vikram.name]);
  await expect(page.locator('#data-list tbody tr td')).toHaveText([vikram.name, vikram.cardno, vikram.phone, /@|^$/, 'View Photo']);

  await search(page, 'a');
  await expect.poll(() => names(page).count()).toBeGreaterThan(5);
  await search(page, 'nobody of this name');
  await expect(table(page)).toBeHidden();
  await search(page, 'vikram');
  await expect(table(page)).toBeVisible();
  await search(page, '   ');
  await expect(table(page)).toBeHidden();
});

test('a member photo opens large, only once, and closes with the cross or Escape', async ({ staff, db, world }) => {
  const page = await staff('admin', AVT);
  await db('UPDATE card_db SET pfp = ? WHERE cardno = ?', [PHOTO, world.people.vikram.cardno]);
  await search(page, world.people.vikram.name);
  const link = page.getByText('View Photo');
  const photo = page.locator('#photoOverlay img');
  await link.click();
  await expect(photo).toHaveAttribute('src', PHOTO);
  await link.dispatchEvent('click');
  await expect(page.locator('#photoOverlay')).toHaveCount(1);
  await page.getByText('❌').click();
  await expect(photo).toHaveCount(0);
  await link.click();
  await page.keyboard.press('Escape');
  await expect(photo).toHaveCount(0);
});

test('a name with markup in it is shown as plain text', async ({ staff, world }) => {
  const page = await staff('avtAdmin', AVT);
  await search(page, world.people.tricky.name);
  await expect(names(page)).toHaveText([world.people.tricky.name]);
});

test('only AVT staff can look up cards, and no password or push address is sent', async ({ staff, stack, api }) => {
  await stack.control('POST /reset');
  for (const role of ['roomAdmin', 'smilesAdmin', undefined]) {
    expect((await api('GET', '/admin/avt/search/a', undefined, role)).status).toBe(401);
    expect((await api('GET', '/admin/avt/getAll', undefined, role)).status).toBe(401);
  }
  const { body } = await api('GET', '/admin/avt/search/vikram', undefined, 'avtAdmin');
  expect(body.data[0]).not.toHaveProperty('password');
  expect(body.data[0]).not.toHaveProperty('token');
  const page = await staff('roomAdmin', AVT);
  await expect(page).not.toHaveURL(/avt/);
});

for (const [when, prepare, signedIn] of [
  ['the server is down', (stack) => stack.control('POST /network', { mode: 'down', match: '/avt/' }), {}],
  ['the sign-in has expired', () => {}, { token: 'expired' }]
]) {
  test(`AVT staff are told a search failed when ${when}`, async ({ staff, stack }) => {
    test.fail(true, 'known: a failed AVT search shows nothing at all, so staff think nobody matched');
    const page = await staff('avtAdmin', null, signedIn);
    await page.goto(stack.panel + AVT);
    await prepare(stack);
    const asked = page.waitForRequest((r) => r.url().includes('/avt/search'));
    await search(page, 'vikram');
    await asked;
    await expect(page.getByText(/no results|failed|error|expired/i)).toBeVisible({ timeout: 2000 });
  });
}

test('a slow earlier search does not replace the results of a later one', async ({ staff, stack, world }) => {
  test.fail(true, 'known: a slow earlier AVT search can land after a later one and replace its results');
  const page = await staff('avtAdmin', AVT);
  await stack.control('POST /network', { mode: 'slow', match: 'search/vikram', ms: 2000 });
  const slow = page.waitForResponse((r) => r.url().includes('search/vikram'));
  const asked = page.waitForRequest((r) => r.url().includes('search/vikram'));
  await search(page, 'vikram');
  await asked;
  await search(page, world.people.hetal.name);
  await expect(names(page)).toHaveText([world.people.hetal.name]);
  await (await slow).finished();
  await expect(names(page)).toHaveText([world.people.hetal.name], { timeout: 1000 });
});

test('the backend holds Smilestones staff to the booking cutoff and to a matching card and phone', async ({ stack, api, db, world }) => {
  await stack.control('POST /reset');
  const { asha, vikram } = world.people;
  const day = (n) => new Date(Date.parse(world.today) + n * 86400000).toISOString().slice(0, 10);
  const book = (body, role = 'smilesAdmin') => api('POST', '/admin/food/bulk_booking', { guestCount: 3, lunch: 1, department: 'Smilestones', cardno: asha.cardno, ...body }, role);
  const count = async () => (await db('SELECT COUNT(*) AS n FROM bulk_food_booking'))[0].n;
  const before = await count();
  for (const date of [day(-1), day(0)]) expect((await book({ date })).status).toBe(403);
  expect((await book({ date: day(3), mobno: vikram.phone })).status).toBe(404);
  expect((await book({ date: day(3) }, 'avtAdmin')).status).toBe(401);
  expect(await count()).toBe(before);
  expect((await book({ date: day(3) })).status).toBeLessThan(300);
  expect(await count()).toBe(before + 1);
});
