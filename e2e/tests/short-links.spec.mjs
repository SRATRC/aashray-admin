// Short links: each team makes, finds, switches off and removes its own.
import { test, expect, saw } from '../test.mjs';

const PAGE = '/admin/common/shortLinks.html';
const rows = (page) => page.locator('#linksTable tbody tr');
const row = (page, slug) => rows(page).filter({ has: page.getByRole('cell', { name: slug, exact: true }) });
const create = async (page, slug, url, type) => {
  await page.locator('#slug').fill(slug);
  await page.locator('#target_url').fill(url);
  if (type) await page.locator('#type').selectOption(type);
  await page.getByRole('button', { name: 'Create Link' }).click();
};
const visit = (stack, slug) => fetch(`${stack.url}/go/${slug}`, { redirect: 'manual' });
const card = (page, name) => page.locator('#summaryCards .dashboard-card').filter({ hasText: name }).locator('.summary-value');

test('a link is made, opened, counted, copied, switched off and removed', async ({ staff, stack, db, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await staff('foodAdmin', PAGE);
  await expect(page.getByRole('cell', { name: 'No links found' })).toBeVisible();
  await create(page, 'menu-today', 'https://example.invalid/menu');
  await saw(page, /created successfully/);
  await expect(row(page, 'menu-today')).toContainText('🟢 Active');
  expect((await db("SELECT type, createdBy, target_url FROM short_links WHERE slug = 'menu-today'"))[0])
    .toEqual({ type: 'food', createdBy: 'foodAdmin', target_url: 'https://example.invalid/menu' });

  const hop = await visit(stack, 'menu-today');
  expect([hop.status, hop.headers.get('location')]).toEqual([302, 'https://example.invalid/menu']);
  await page.reload();
  await expect(card(page, 'Total Clicks')).toHaveText('1');

  await row(page, 'menu-today').getByRole('button', { name: 'Copy' }).click();
  await saw(page, /Copied/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/go\/menu-today$/);

  await row(page, 'menu-today').getByRole('button', { name: 'Disable' }).click();
  await expect(row(page, 'menu-today')).toContainText('🔴 Disabled');
  await expect(card(page, 'Disabled Links')).toHaveText('1');
  expect((await visit(stack, 'menu-today')).status).toBe(404);
  await row(page, 'menu-today').getByRole('button', { name: 'Enable' }).click();
  await expect(row(page, 'menu-today')).toContainText('🟢 Active');

  page.answer = false;
  await row(page, 'menu-today').getByRole('button', { name: 'Delete' }).click();
  await expect(row(page, 'menu-today')).toBeVisible();
  await row(page, 'menu-today').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('cell', { name: 'No links found' })).toBeVisible();
  expect(await db("SELECT slug FROM short_links WHERE slug = 'menu-today'")).toEqual([]);
});

test('a taken or badly written name is refused and nothing is saved', async ({ staff, db }) => {
  const page = await staff('wifiAdmin', PAGE);
  await create(page, 'wifi-help', 'https://example.invalid/other');
  await saw(page, /Slug already exists/);
  await create(page, 'guest wifi!', 'https://example.invalid/other');
  await saw(page, /Invalid slug format/);
  await create(page, 'script-link', 'javascript:alert(1)');
  await saw(page, /valid HTTP/);
  expect((await db("SELECT target_url FROM short_links WHERE slug = 'wifi-help'"))[0].target_url).toBe('https://example.invalid/wifi');
  expect(await db('SELECT COUNT(*) AS n FROM short_links')).toEqual([{ n: 1 }]);
  await expect(page.getByRole('button', { name: 'Create Link' })).toBeEnabled();
});

test('pressing Create twice makes one link', async ({ staff, db }) => {
  const page = await staff('wifiAdmin', PAGE);
  await page.locator('#slug').fill('twice');
  await page.locator('#target_url').fill('https://example.invalid/twice');
  await page.getByRole('button', { name: 'Create Link' }).dblclick();
  await saw(page, /created successfully/);
  await expect(row(page, 'twice')).toBeVisible();
  expect(await db("SELECT COUNT(*) AS n FROM short_links WHERE slug = 'twice'")).toEqual([{ n: 1 }]);
  expect(page.dialogs).toHaveLength(1);
});

test('the list can be searched and narrowed by team and state', async ({ staff, api }) => {
  for (const [slug, type, path] of [['room-rules', 'room', 'rules'], ['bus-time', 'travel', 'bus'], ['old-bus', 'travel', 'gone']]) {
    expect((await api('POST', '/short-links', { slug, type, target_url: `https://example.invalid/${path}` }, 'admin')).status).toBe(201);
  }
  const page = await staff('admin', PAGE);
  await expect(card(page, 'Total Links')).toHaveText('4');
  await row(page, 'old-bus').getByRole('button', { name: 'Disable' }).click();
  await expect(card(page, 'Active Links')).toHaveText('3');

  const slugs = () => rows(page).locator('td:nth-child(2)').allTextContents();
  await page.getByPlaceholder('Search links...').fill('BUS');
  await expect.poll(async () => (await slugs()).sort()).toEqual(['bus-time', 'old-bus']);
  await page.locator('#statusFilter').selectOption('inactive');
  await expect.poll(slugs).toEqual(['old-bus']);
  await page.getByPlaceholder('Search links...').fill('');
  await page.locator('#statusFilter').selectOption('all');
  await page.locator('#typeFilter').selectOption('room');
  await expect.poll(slugs).toEqual(['room-rules']);
  await page.getByPlaceholder('Search links...').fill('zzz');
  await expect(page.getByRole('cell', { name: 'No links found' })).toBeVisible();
});

test('a team cannot see or touch another team\'s links', async ({ staff, api, db }) => {
  const page = await staff('accountsAdmin', PAGE);
  await expect(page.getByRole('cell', { name: 'No links found' })).toBeVisible();
  await expect(page.locator('#type option')).toHaveText([/Accounts/]);
  const [{ id }] = await db("SELECT id FROM short_links WHERE slug = 'wifi-help'");
  expect((await api('GET', '/short-links/wifi', null, 'accountsAdmin')).status).toBe(401);
  expect((await api('POST', '/short-links', { slug: 'x-wifi', type: 'wifi', target_url: 'https://example.invalid' }, 'accountsAdmin')).status).toBe(403);
  expect((await api('PUT', `/short-links/${id}`, { active: false }, 'accountsAdmin')).status).toBe(403);
  expect((await api('DELETE', `/short-links/${id}`, null, 'accountsAdmin')).status).toBe(403);
  expect((await api('POST', '/short-links', { slug: 'x', type: 'accounts', target_url: 'https://example.invalid' }, 'gateAdmin')).status).toBeGreaterThanOrEqual(400);
  expect(await db("SELECT slug, active FROM short_links")).toEqual([{ slug: 'wifi-help', active: 1 }]);
});

test('the page says so when the server cannot be reached, and keeps what was typed', async ({ staff, stack, db }) => {
  const page = await staff('wifiAdmin', PAGE);
  await expect(row(page, 'wifi-help')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/short-links' });
  await create(page, 'during-outage', 'https://example.invalid/o');
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(0);
  await expect(page.locator('#slug')).toHaveValue('during-outage');
  await row(page, 'wifi-help').getByRole('button', { name: 'Disable' }).click();
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(1);
  await page.reload();
  await saw(page, /Failed to fetch short links/);
  await stack.control('POST /network', { mode: 'up' });
  expect(await db('SELECT slug, active FROM short_links')).toEqual([{ slug: 'wifi-help', active: 1 }]);
});
