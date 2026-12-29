// Signing in and out, people who may no longer come in, expired logins and share links for outsiders.
import crypto from 'node:crypto';
import { test, expect, saw } from '../test.mjs';

const signInAs = async (page, username, password) => {
  await page.getByLabel('Username:').fill(username);
  await page.getByLabel('Password:').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
};

const expiredToken = (user) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ user, iat: 1000, exp: 2000 })}`;
  return `${body}.${crypto.createHmac('sha256', 'e2e').update(body).digest('base64url')}`;
};

const shareLink = async (api, stack, data = {}) => {
  const made = await api('POST', '/admin/temporary-access/generate', { slug: 'gate-view', scope: { utsavId: 1, location: 'Research Centre' }, days: 7, ...data }, 'admin');
  expect(made.status).toBe(200);
  const hop = await fetch(`${stack.url}/go/${data.slug || 'gate-view'}`, { redirect: 'manual' });
  expect(hop.status).toBe(302);
  return hop.headers.get('location');
};

test('a staff member signs in, sees the home page and signs out for good', async ({ page, stack }) => {
  await page.goto(`${stack.panel}/admin/index.html`);
  await signInAs(page, 'foodAdmin', stack.world.password);
  await expect(page).toHaveURL(/adminhome\.html$/);
  await expect(page.getByRole('link', { name: 'Food Management' })).toBeVisible();

  await page.goto(`${stack.panel}/admin/index.html`);
  await expect(page, 'someone signed in is not asked again').toHaveURL(/adminhome\.html$/);

  await page.getByRole('link', { name: 'Logout' }).click();
  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  await page.goto(`${stack.panel}/admin/adminhome.html`);
  await expect(page).toHaveURL(/admin\/index\.html$/);
  expect(await page.evaluate(() => sessionStorage.getItem('token'))).toBeNull();
});

test('a wrong password, an unknown name and someone who left are all turned away', async ({ page, stack }) => {
  await page.goto(`${stack.panel}/admin/index.html`);
  for (const [name, password] of [['foodAdmin', 'wrong-password'], ['nobody', stack.world.password], ['left-the-team', stack.world.password]]) {
    page.dialogs.length = 0;
    await signInAs(page, name, password);
    await saw(page, /Login failed/);
    await expect(page).toHaveURL(/admin\/index\.html$/);
    expect(await page.evaluate(() => sessionStorage.getItem('token'))).toBeNull();
  }
});

test('the kiosk account lands on the kiosk and an account without any job stays outside', async ({ page, stack, db }) => {
  await page.goto(`${stack.panel}/admin/index.html`);
  await signInAs(page, 'kioskAdmin', stack.world.password);
  await expect(page).toHaveURL(/selfKiosk\.html$/);
  await page.evaluate(() => sessionStorage.clear());

  await db('DELETE FROM admin_roles WHERE user_id = (SELECT id FROM admin_users WHERE username = ?)', ['wifiAdmin']);
  await page.goto(`${stack.panel}/admin/index.html`);
  await signInAs(page, 'wifiAdmin', stack.world.password);
  await saw(page, /no valid role assigned/);
});

test('someone removed from the team while signed in can no longer do anything', async ({ staff, db, allow }) => {
  const page = await staff('wifiAdmin', '/admin/common/shortLinks.html');
  await expect(page.getByRole('cell', { name: 'wifi-help', exact: true })).toBeVisible();
  await db("UPDATE admin_users SET status = 'inactive' WHERE username = 'wifiAdmin'");
  await page.locator('#slug').fill('after-leaving');
  await page.locator('#target_url').fill('https://example.invalid/x');
  await page.locator('#type').selectOption('wifi');
  await page.getByRole('button', { name: 'Create Link' }).click();
  await saw(page, /Account Deactivated/);
  expect(await db("SELECT slug FROM short_links WHERE slug = 'after-leaving'")).toEqual([]);
});

test('an expired login shows nothing and changes nothing', async ({ page, stack, db }) => {
  const [admin] = await db("SELECT id, username, status FROM admin_users WHERE username = 'admin'");
  await page.addInitScript((token) => {
    sessionStorage.setItem('token', token);
    sessionStorage.setItem('roles', '["superAdmin"]');
  }, expiredToken(admin));
  await page.goto(`${stack.panel}/admin/common/shortLinks.html`);
  await saw(page, /Failed to fetch short links|Invalid or expired token/);
  await expect(page.getByRole('cell', { name: 'wifi-help', exact: true })).toHaveCount(0);
});

test('an outsider with a share link sees that one page and nothing else', async ({ page, stack, api, db }) => {
  const address = await shareLink(api, stack, { notes: 'Gate volunteer' });
  await page.goto(address);
  await expect(page.locator('body')).toContainText('Utsav');
  await expect.poll(() => page.url()).not.toContain('token=');
  expect(await page.evaluate(() => sessionStorage.getItem('username'))).toBe('Gate volunteer');
  expect((await db("SELECT click_count FROM short_links WHERE slug = 'gate-view'"))[0].click_count).toBe(1);

  await page.goto(`${stack.panel}/admin/account/index.html`);
  await saw(page, /do not have access to this section with your share link/);

  const token = new URL(address).searchParams.get('token');
  const call = (method, path, body) => fetch(`${stack.url}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  expect((await call('GET', '/admin/sudo/fetch_all_admins')).status).toBe(401);
  expect((await call('POST', '/short-links', { slug: 'sneaky', target_url: 'https://example.invalid', type: 'utsav' })).status).toBeGreaterThanOrEqual(400);
  expect(await db("SELECT slug FROM short_links WHERE slug = 'sneaky'")).toEqual([]);
});

test('a share link that was cancelled or altered lets nobody in', async ({ page, stack, api }) => {
  const address = await shareLink(api, stack);
  const token = new URL(address).searchParams.get('token');
  const links = await api('GET', '/admin/temporary-access/list', null, 'admin');
  expect((await api('PATCH', `/admin/temporary-access/${links.body.data[0].id}/toggle`, null, 'admin')).status).toBe(200);
  expect((await fetch(`${stack.url}/go/gate-view`, { redirect: 'manual' })).status).toBe(404);
  const read = await fetch(`${stack.url}/api/v1/admin/utsav/fetch`, { headers: { authorization: `Bearer ${token}` } });
  expect(read.status).toBe(401);
  expect((await read.json()).message).toMatch(/revoked/);

  await page.goto(`${stack.panel}/admin/utsav/utsavReport.html?token=garbage`);
  await saw(page, /invalid or has expired/);
  await expect(page).toHaveURL(/admin\/index\.html/);
});

test('a staff member who opens a share link keeps their own access', async ({ staff, stack, api }) => {
  const address = await shareLink(api, stack);
  const page = await staff('admin', null);
  await page.goto(address);
  await expect(page.locator('body')).toContainText('Utsav');
  await page.goto(`${stack.panel}/admin/sudo/index.html`);
  await expect(page.getByRole('cell', { name: 'foodAdmin', exact: true })).toBeVisible();
});

test('a cancelled share link stays dead when the same short name is used again', async ({ stack, api }) => {
  test.fail(true, 'known: making a new share link with a cancelled link\'s short name brings the old cancelled link back to life');
  const old = new URL(await shareLink(api, stack)).searchParams.get('token');
  const links = await api('GET', '/admin/temporary-access/list', null, 'admin');
  await api('PATCH', `/admin/temporary-access/${links.body.data[0].id}/toggle`, null, 'admin');
  await shareLink(api, stack, { scope: { utsavId: 2 }, notes: 'someone else' });
  const read = await fetch(`${stack.url}/api/v1/admin/utsav/fetch`, { headers: { authorization: `Bearer ${old}` } });
  expect(read.status).toBe(401);
});
