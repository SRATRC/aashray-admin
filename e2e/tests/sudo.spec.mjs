// Staff accounts, roles and the share links the super admin hands out.
import { test, expect, saw } from '../test.mjs';

const LIST = '/admin/sudo/index.html';
const ASHA = '1000000101';
const login = (api, username, password) => api('POST', '/admin/auth/login', { username, password });
const account = (page, username) => page.locator('#adminTable tbody tr').filter({ has: page.getByRole('cell', { name: username, exact: true }) });
const rolesOf = async (db, username) =>
  (await db("SELECT r.role_name FROM admin_roles r JOIN admin_users u ON u.id = r.user_id WHERE u.username = ? AND r.status = 'active' ORDER BY r.role_name", [username])).map((r) => r.role_name);
const statusOf = async (db, username) => (await db('SELECT status FROM admin_users WHERE username = ?', [username]))[0].status;
const create = async (page, username, roles, cardno = '') => {
  await page.getByLabel('Username:').fill(username);
  await page.getByLabel('Password:').fill('Welcome@2027');
  await page.getByLabel('Roles:').fill(roles);
  await page.getByLabel(/Card No/).fill(cardno);
  await page.getByRole('button', { name: 'Create Admin' }).click();
};

test('a new staff account is made, told by WhatsApp, and can do only its jobs', async ({ staff, db, api, sent }) => {
  const page = await staff('admin', LIST);
  await page.getByRole('link', { name: 'Add New Admin User' }).or(page.getByRole('button', { name: 'Add New Admin User' })).click();
  await create(page, 'meera-desk', 'foodAdmin,roomAdmin', ASHA);
  await saw(page, /meera-desk created successfully/);
  await expect(account(page, 'meera-desk')).toContainText('active');
  await expect(account(page, 'meera-desk')).toContainText(ASHA);
  expect(await rolesOf(db, 'meera-desk')).toEqual(['foodAdmin', 'roomAdmin']);
  expect((await login(api, 'meera-desk', 'Welcome@2027')).body.roles.sort()).toEqual(['foodAdmin', 'roomAdmin']);
  await expect.poll(async () => (await sent()).whatsapp.map((m) => m.to)).toContainEqual(expect.stringContaining('5000000101'));
});

test('a name already in use or a role that does not exist makes no account', async ({ staff, db, allow }) => {
  allow({ server: /auth\/create/ });
  const page = await staff('admin', '/admin/sudo/createAdmin.html');
  const count = async () => (await db('SELECT COUNT(*) AS n FROM admin_users'))[0].n;
  const before = await count();
  await create(page, 'foodAdmin', 'roomAdmin');
  await expect(page.locator('#statusMessage')).not.toBeEmpty();
  await create(page, 'ghost', 'noSuchRole');
  await expect(page.locator('#statusMessage')).not.toBeEmpty();
  expect(await count()).toBe(before);
  expect(await rolesOf(db, 'foodAdmin')).toEqual(['foodAdmin']);
});

test('switching an account off stops its sign-in, and switching it on restores it', async ({ staff, db, api, sent }) => {
  await db('UPDATE admin_users SET cardno = ? WHERE username = ?', [ASHA, 'foodAdmin']);
  const page = await staff('admin', LIST);
  await page.getByPlaceholder('Search...').fill('foodAdmin');
  await account(page, 'foodAdmin').getByRole('link', { name: 'Deactivate' }).click();
  await saw(page, /foodAdmin has been deactivated/);
  await expect(account(page, 'foodAdmin')).toContainText('inactive');
  expect(await statusOf(db, 'foodAdmin')).toBe('inactive');
  expect((await login(api, 'foodAdmin', 'Aashray@123')).body.message).toBe('Account Deactivated');
  await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain('deactivated');

  await account(page, 'foodAdmin').getByRole('link', { name: 'Activate' }).click();
  await saw(page, /foodAdmin has been activated/);
  expect(await statusOf(db, 'foodAdmin')).toBe('active');
  expect((await login(api, 'foodAdmin', 'Aashray@123')).status).toBe(200);
});

test('a password is reset only when long enough, and the old one stops working', async ({ staff, db, api, sent }) => {
  await db('UPDATE admin_users SET cardno = ? WHERE username = ?', [ASHA, 'roomAdmin']);
  const page = await staff('admin', LIST);
  await account(page, 'roomAdmin').getByRole('link', { name: 'Reset Password' }).click();
  await page.getByLabel('New Password:').fill('short');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  if (!page.dialogs.length) await page.locator('#newAdminPassword').evaluate((i) => i.removeAttribute('minlength'));
  if (!page.dialogs.length) await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await saw(page, /at least 8 characters/);
  expect((await login(api, 'roomAdmin', 'Aashray@123')).status).toBe(200);

  await page.getByLabel('New Password:').fill('Brand-new-2027');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await saw(page, /Password reset successfully for roomAdmin/);
  expect((await login(api, 'roomAdmin', 'Aashray@123')).status).toBe(401);
  expect((await login(api, 'roomAdmin', 'Brand-new-2027')).status).toBe(200);
  await expect.poll(async () => JSON.stringify((await sent()).whatsapp)).toContain('roomAdmin');

  await account(page, 'foodAdmin').getByRole('link', { name: 'Reset Password' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#newAdminPassword')).toBeHidden();
});

test('a password reset for an account that is switched off is refused', async ({ staff, db }) => {
  await db("UPDATE admin_users SET status = 'inactive' WHERE username = 'cardAdmin'");
  const page = await staff('admin', LIST);
  await account(page, 'cardAdmin').getByRole('link', { name: 'Reset Password' }).click();
  await page.getByLabel('New Password:').fill('Brand-new-2027');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await saw(page, /Account is deactivated/);
});

test('the list shows everyone and can be searched and sorted', async ({ staff, db }) => {
  const [{ n }] = await db('SELECT COUNT(*) AS n FROM admin_users');
  const page = await staff('admin', LIST);
  const rows = page.locator('#adminTable tbody tr:visible');
  await expect(rows).toHaveCount(n);
  await expect(rows.last()).toContainText('left-the-team');
  await page.getByPlaceholder('Search...').fill('utsav');
  await expect(rows).toHaveCount(3);
  await page.getByPlaceholder('Search...').fill('');
  await page.locator('#adminTable thead').getByText('Username', { exact: true }).click();
  const names = await rows.locator('td:nth-child(2)').allTextContents();
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
});

test('the pages that switch an account off and on by name', async ({ staff, db }) => {
  const page = await staff('admin', '/admin/sudo/deactivateAdmin.html');
  await page.getByLabel('Username:').fill('avtAdmin');
  await page.getByRole('button', { name: 'Deactivate Admin' }).click();
  await expect(page.getByText('Admin deactivated successfully!')).toBeVisible();
  expect(await statusOf(db, 'avtAdmin')).toBe('inactive');

  await page.goto(page.url().replace('deactivateAdmin', 'activateAdmin'));
  await page.getByLabel(/Username/).fill('nobody-here');
  await page.getByRole('button', { name: 'Activate Admin' }).click();
  await expect(page.getByText(/Admin user not found/)).toBeVisible();
  await page.getByLabel(/Username/).fill('avtAdmin');
  await page.getByRole('button', { name: 'Activate Admin' }).click();
  await expect(page.getByText('Admin activated successfully!')).toBeVisible();
  expect(await statusOf(db, 'avtAdmin')).toBe('active');
});

test('a role is added once, then removed', async ({ staff, db }) => {
  const page = await staff('admin', '/admin/sudo/createRole.html');
  await page.getByLabel('Role Name:').fill('libraryAdmin');
  await page.getByRole('button', { name: 'Create Role' }).click();
  await saw(page, /Role created successfully/);
  const row = page.locator('#rolesList tbody tr').filter({ hasText: 'libraryAdmin' });
  await expect(row).toBeVisible();

  await page.getByRole('link', { name: 'Add New Admin Role' }).or(page.getByRole('button', { name: 'Add New Admin Role' })).click();
  await page.getByLabel('Role Name:').fill('libraryAdmin');
  await page.getByRole('button', { name: 'Create Role' }).click();
  await expect(page.getByText(/name already taken/)).toBeVisible();
  await page.goBack();
  await page.reload();

  page.answer = false;
  await row.getByText('Delete').click();
  await expect(row).toBeVisible();
  await row.getByText('Delete').click();
  await saw(page, /role deleted/);
  await expect(row).toHaveCount(0);
  expect(await db("SELECT name FROM roles WHERE name = 'libraryAdmin'")).toEqual([]);
});

test('a role that someone holds is not taken away by deleting it', async ({ staff, db, allow }) => {
  allow({ server: /sudo\/role/ });
  const page = await staff('admin', '/admin/sudo/fetchRoles.html');
  await page.locator('#rolesList tbody tr').filter({ has: page.getByRole('cell', { name: 'foodAdmin', exact: true }) }).getByText('Delete').click();
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(1);
  expect(await rolesOf(db, 'foodAdmin')).toEqual(['foodAdmin']);
  expect(await db("SELECT name FROM roles WHERE name = 'foodAdmin'")).toHaveLength(1);
});

test('the delete-role page removes a role and says when there is no such role', async ({ staff, db, allow }) => {
  allow({ server: /sudo\/role/ });
  await db("INSERT INTO roles (name, status, createdAt, updatedAt, updatedBy) VALUES ('tempRole', 'active', NOW(), NOW(), 'test')");
  const page = await staff('admin', '/admin/sudo/deleteRole.html');
  await page.getByLabel('Role Name:').fill('tempRole');
  await page.getByRole('button', { name: 'Delete Role' }).click();
  await expect(page.getByText('role deleted')).toBeVisible();
  await page.getByLabel('Role Name:').fill('tempRole');
  await page.getByRole('button', { name: 'Delete Role' }).click();
  await expect(page.getByText(/Failed to delete role/)).toBeVisible();
});

test('a person\'s roles are replaced, and unknown roles or people are refused', async ({ staff, db }) => {
  const [{ id }] = await db("SELECT id FROM admin_users WHERE username = 'gateAdmin'");
  const page = await staff('admin', '/admin/sudo/fetchRoles.html');
  await page.locator('#rolesList tbody tr').filter({ has: page.getByRole('cell', { name: 'foodAdmin', exact: true }) }).getByText('Edit').click();
  await expect(page.locator('#roles')).toHaveValue('foodAdmin');
  const save = async (userid, roles) => {
    await page.locator('#userid').fill(String(userid));
    await page.locator('#roles').fill(roles);
    await page.getByRole('button', { name: /Update/ }).click();
  };
  await save(id, 'foodAdmin,avtAdmin');
  await expect(page.getByText('Roles updated successfully!')).toBeVisible();
  expect(await rolesOf(db, 'gateAdmin')).toEqual(['avtAdmin', 'foodAdmin']);
  await save(id, 'wizard');
  await expect(page.getByText(/Unknown roles: wizard/)).toBeVisible();
  await save(99999, 'foodAdmin');
  await expect(page.getByText(/Unknown admin ids/)).toBeVisible();
  expect(await rolesOf(db, 'gateAdmin')).toEqual(['avtAdmin', 'foodAdmin']);
});

test('no other role can manage accounts, even by calling the server', async ({ staff, api, db }) => {
  for (const [method, path, body] of [
    ['GET', '/admin/sudo/fetch_all_admins'], ['PUT', '/admin/sudo/deactivate/admin'], ['POST', '/admin/sudo/role/mine'],
    ['PUT', '/admin/sudo/update_roles', { userid: 3, roles: ['superAdmin'] }],
    ['POST', '/admin/auth/create', { username: 'x', password: 'Welcome@2027', roles: ['superAdmin'] }],
    ['POST', '/admin/auth/reset-password', { username: 'admin', newPassword: 'Stolen-2027' }],
    ['POST', '/admin/temporary-access/generate', { slug: 'x', scope: {} }]
  ]) {
    expect((await api(method, path, body, 'officeAdmin')).status, `${method} ${path}`).toBeGreaterThanOrEqual(401);
  }
  expect(await statusOf(db, 'admin')).toBe('active');
  expect((await login(api, 'admin', 'Aashray@123')).status).toBe(200);
  const page = await staff('officeAdmin', LIST);
  await saw(page, /not authorized/);
});

test('the super admin cannot switch off their own account', async ({ staff, db }) => {
  test.fail(true, 'known: the admin list lets you deactivate your own account, which locks you out');
  const page = await staff('admin', LIST);
  await account(page, 'admin').getByRole('link', { name: 'Deactivate' }).click();
  await expect.poll(() => page.dialogs.length).toBeGreaterThan(0);
  expect(await statusOf(db, 'admin')).toBe('active');
});

test('the header links on the delete-role page lead somewhere', async ({ staff }) => {
  test.fail(true, 'known: the Home and Admin Management links on the delete-role page go to pages that do not exist');
  const page = await staff('admin', '/admin/sudo/deleteRole.html');
  for (const href of await page.locator('.header a[href$=".html"]').evaluateAll((a) => a.map((x) => x.href))) {
    expect((await page.request.get(href)).status(), href).toBe(200);
  }
});
