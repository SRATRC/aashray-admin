// The super admin's temporary share links: make, hand out, watch, cancel.
import { test, expect, saw } from '../test.mjs';

const PAGE = '/admin/sudo/shareLinkGenerator.html';
const rows = (page) => page.locator('#linksTableBody tr');
const ready = async (page) => expect(page.locator('#utsavSelect option').nth(1)).toBeAttached();
const generate = (page) => page.getByRole('button', { name: 'Generate Temporary Share Link' }).click();

test('an Utsav report link is made, opened by an outsider, counted and cancelled', async ({ staff, stack, db, browser, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('admin', PAGE);
  await ready(page);
  await page.locator('#utsavSelect').selectOption('1');
  await page.getByLabel(/Location/).first().fill('Research Centre');
  await page.getByLabel('Shortlink Slug:').fill('volunteers');
  await page.getByLabel(/Validity/).selectOption('3');
  await page.getByLabel(/Description/).fill('<i>Gate</i> team');
  await generate(page);

  await expect(page.locator('#resultShortUrl')).toHaveValue(/\/go\/volunteers$/);
  await expect(page.locator('#resultFullUrl')).toHaveValue(/utsavReport\.html\?utsavId=1&location=Research\+Centre&token=/);
  await page.getByRole('button', { name: 'Copy Short Link' }).click();
  await saw(page, /Copied/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/go\/volunteers$/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('Research Centre | Utsav #1');
  await expect(rows(page)).toContainText('Active');
  const [link] = await db("SELECT target_url, type, createdBy FROM short_links WHERE slug = 'volunteers'");
  const claims = JSON.parse(Buffer.from(new URL(link.target_url).searchParams.get('token').split('.')[1], 'base64url'));
  expect([link.type, link.createdBy, claims.role, claims.exp - claims.iat]).toEqual(['utsav', 'admin', 'utsavAdminReadOnly', 3 * 86400]);

  const outsider = await (await browser.newContext()).newPage();
  const hop = await fetch(`${stack.url}/go/volunteers`, { redirect: 'manual' });
  await outsider.goto(hop.headers.get('location'));
  await expect(outsider.locator('body')).toContainText('Utsav');
  await outsider.context().close();

  await page.reload();
  await expect(rows(page).locator('td').nth(2)).toHaveText('1');
  await rows(page).getByRole('button', { name: 'Copy' }).click();
  await saw(page, /Short link copied/);
  page.answer = false;
  await rows(page).getByRole('button', { name: 'Revoke' }).click();
  await expect(rows(page)).toContainText('Active');
  await rows(page).getByRole('button', { name: 'Revoke' }).click();
  await expect(rows(page)).toContainText('Deactivated');
  expect((await fetch(`${stack.url}/go/volunteers`, { redirect: 'manual' })).status).toBe(404);
  await rows(page).getByRole('button', { name: 'Activate' }).click();
  await expect(rows(page)).not.toContainText('Deactivated');
});

test('a link given a last day works until the end of that day in India', async ({ staff, db }) => {
  const page = await staff('admin', PAGE);
  await ready(page);
  await page.locator('#utsavSelect').selectOption('1');
  await page.getByLabel(/Location/).first().fill('Research Centre');
  await page.getByLabel('Shortlink Slug:').fill('till-friday');
  await page.getByLabel(/Validity/).selectOption('custom');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + 5 * 86400000);
  await page.getByLabel(/Valid Until/).fill(day);
  await generate(page);
  await expect(rows(page)).toContainText('till-friday');
  const [link] = await db("SELECT target_url FROM short_links WHERE slug = 'till-friday'");
  const claims = JSON.parse(Buffer.from(new URL(link.target_url).searchParams.get('token').split('.')[1], 'base64url'));
  expect(claims.exp * 1000).toBeGreaterThan(Date.parse(`${day}T23:58:00+05:30`));
  expect(claims.exp * 1000).toBeLessThanOrEqual(Date.parse(`${day}T23:59:59+05:30`));
});

test('a share link to another admin page can be made', async ({ staff, db }) => {
  test.fail(true, 'known: the Custom Admin Page share link always fails with "Invalid or missing role"');
  const page = await staff('admin', PAGE);
  await ready(page);
  await page.getByLabel(/Resource/).selectOption('custom');
  await page.getByLabel('Admin Target Path:').fill('/admin/adhyayan/adhyayanReport.html');
  await page.getByLabel('Access Role:').selectOption('adhyayanAdminReadOnly');
  await page.getByLabel(/Scope Location/).fill('Kolkata');
  await page.getByLabel('Shortlink Slug:').fill('kol-report');
  await generate(page);
  await expect.poll(async () => page.dialogs.length + (await rows(page).filter({ hasText: 'kol-report' }).count())).toBeGreaterThan(0);
  expect(page.dialogs).toEqual([]);
  expect((await db("SELECT target_url FROM short_links WHERE slug = 'kol-report'"))[0].target_url).toMatch(/adhyayanReport\.html\?location=Kolkata&token=/);
});

test('a link with a bad short name or a missing utsav is not made', async ({ staff, db }) => {
  const page = await staff('admin', PAGE);
  await ready(page);
  await page.getByLabel(/Location/).first().fill('Research Centre');
  await page.getByLabel('Shortlink Slug:').fill('gate team');
  await generate(page);
  await saw(page, /select an Utsav/);
  await page.locator('#utsavSelect').selectOption('1');
  await page.getByLabel('Shortlink Slug:').evaluate((i) => i.removeAttribute('pattern'));
  await page.getByLabel('Shortlink Slug:').fill('gate team');
  await generate(page);
  await saw(page, /Invalid slug format/);
  await expect(page.getByRole('button', { name: 'Generate Temporary Share Link' })).toBeEnabled();
  expect(await db('SELECT COUNT(*) AS n FROM short_links')).toEqual([{ n: 1 }]);
});

test('a new share link does not take over a short link that already exists', async ({ staff, db }) => {
  test.fail(true, 'known: making a share link with the short name of an existing link silently replaces that link');
  const page = await staff('admin', PAGE);
  await ready(page);
  await page.locator('#utsavSelect').selectOption('1');
  await page.getByLabel(/Location/).first().fill('Research Centre');
  await page.getByLabel('Shortlink Slug:').fill('wifi-help');
  await generate(page);
  await expect.poll(async () => page.dialogs.length + (await page.locator('#resultShortUrl').inputValue()).length).toBeGreaterThan(0);
  expect((await db("SELECT target_url FROM short_links WHERE slug = 'wifi-help'"))[0].target_url).toBe('https://example.invalid/wifi');
});
