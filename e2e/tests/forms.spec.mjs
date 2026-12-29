// The form builder and the list of forms: a team makes, changes, copies and removes its forms.
import { test, expect, saw } from '../test.mjs';

// The departments every real deployment has; the shared test data only has the maintenance ones.
test.beforeEach(async ({ db, watched }) => {
  for (const name of ['food', 'wifi', 'utsav', 'room']) {
    await db("INSERT IGNORE INTO departments (dept_name, dept_head, dept_email, updatedBy, createdAt, updatedAt) VALUES (?, 'Head', 'head@example.invalid', 'test', NOW(), NOW())", [name]);
  }
});

const LIST = '/admin/forms/index.html';
const BUILD = '/admin/forms/create.html';
const cards = (page) => page.locator('#fieldsContainer .field-card');
// A blank form the way a returning member of staff gets it: an old draft is offered and thrown away.
const blankForm = async (staff, stack, role) => {
  const page = await staff(role, null);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) localStorage.setItem('form_builder_draft', JSON.stringify({ title: 'old', fields: [], timestamp: Date.now() }));
    sessionStorage.setItem('seeded', '1');
  });
  await page.goto(stack.panel + BUILD);
  await page.getByRole('button', { name: 'Discard' }).click();
  return page;
};
const open = async (page, section) => {
  const inside = section === 'Form Settings' ? page.locator('#formTitle') : page.locator('#addFieldBtn');
  if (!(await inside.isVisible())) await page.locator('.collapsible-header').filter({ hasText: section }).click();
  await expect(inside).toBeVisible();
};
const addQuestion = async (page, label, type, { options, rows, columns, required } = {}) => {
  await open(page, 'Form Fields');
  await page.locator('#addFieldBtn').click();
  const card = cards(page).last();
  await card.locator('.field-type').selectOption(type);
  await card.locator('.field-label').fill(label);
  const fill = async (inputs, button, values) => {
    while ((await card.locator(inputs).count()) < values.length) await card.getByRole('button', { name: button }).click();
    for (const [i, value] of values.entries()) await card.locator(inputs).nth(i).fill(value);
  };
  if (options) await fill('.option-value', 'Add Option', options);
  if (rows) await fill('.grid-row-value', 'Add Row', rows);
  if (columns) await fill('.grid-col-value', 'Add Column', columns);
  if (required !== undefined) await card.locator('.field-required').setChecked(required);
  return card;
};
const save = (page) => page.locator('#saveFormBtn').click();
const stored = async (db, title) => (await db('SELECT * FROM custom_forms WHERE title = ?', [title]))[0];
const listRow = (page, title) => page.locator('#formsBody tr').filter({ hasText: title });
const make = async (api, role, extra = {}) => {
  const made = await api('POST', '/admin/forms', { title: 'Kitchen survey', dept_name: 'food', fields: [{ id: 'name', type: 'text', label: 'Name' }], isPublic: true, authType: 'public', status: 'active', ...extra }, role);
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  return made.body.data.id;
};

test('a team builds a form with several kinds of question and it is saved as built', async ({ staff, stack, db }) => {
  const page = await blankForm(staff, stack, 'foodAdmin');
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill('Paryushan meals');
  await page.getByLabel('Description').first().fill('Tell the kitchen');
  await page.getByLabel('Primary Department').selectOption('food');
  await page.getByLabel('Limit to 1 response').check();
  await page.getByLabel('Allow response editing').check();
  await page.getByLabel('Confirmation Message').fill('Noted.');
  await page.getByLabel('Maximum Submissions Limit').fill('40');
  await page.getByLabel('Form Expiration').fill('2031-03-10T18:30');
  await page.getByLabel('Short URL Slug').fill('paryushan-meals');

  await addQuestion(page, 'Your name', 'text', { required: true });
  await addQuestion(page, 'Jain food?', 'radio', { options: ['Yes', 'No'], required: true });
  await addQuestion(page, 'Meals', 'checkbox', { options: ['Lunch', 'Dinner'] });
  const why = await addQuestion(page, 'Why not', 'textarea');
  await why.getByLabel('Show this field based on logic').check();
  await why.locator('.logic-depends-on').selectOption({ label: 'Jain food?' });
  await why.locator('.logic-value').fill('No');
  await addQuestion(page, 'Days', 'grid_radio', { rows: ['Mon', 'Tue'], columns: ['Come', 'Skip'] });
  await save(page);
  await expect(page.getByText(/Form (created|saved) successfully/).first()).toBeVisible();
  await expect(page).toHaveURL(/create\.html\?id=\d+/);
  await expect(page.locator('#saveFormBtn')).toBeDisabled();

  const form = await stored(db, 'Paryushan meals');
  expect([form.dept_name, form.status, form.limitOneResponse, form.allowEdit, form.maxResponses, form.confirmationMessage]).toEqual(['food', 'active', 1, 1, 40, 'Noted.']);
  expect(new Date(form.expiresAt).toISOString()).toBe('2031-03-10T13:00:00.000Z');
  const fields = typeof form.fields === 'string' ? JSON.parse(form.fields) : form.fields;
  expect(fields.map((f) => [f.id, f.type, f.required])).toEqual([['your_name', 'text', true], ['jain_food', 'radio', true], ['meals', 'checkbox', false], ['why_not', 'textarea', false], ['days', 'grid_radio', false]]);
  expect(fields[1].options).toEqual(['Yes', 'No']);
  expect(fields[3].logic).toMatchObject({ operator: 'equals', value: 'No' });
  expect([fields[4].rows, fields[4].columns]).toEqual([['Mon', 'Tue'], ['Come', 'Skip']]);
  expect((await db("SELECT target_url, type FROM short_links WHERE slug = 'paryushan-meals'"))[0]).toEqual({ type: 'food', target_url: expect.stringContaining(`view.html?id=${form.id}`) });
});

test('an unfinished or clashing form is not saved, and says why', async ({ staff, stack, db }) => {
  const page = await blankForm(staff, stack, 'wifiAdmin');
  await open(page, 'Form Settings');
  const refused = async (message) => {
    await save(page);
    await expect(page.getByText(message).first()).toBeVisible();
  };
  await page.getByLabel('Description').first().fill('x');
  await refused('Form title is required');
  await page.getByLabel('Form Title').fill('Router survey');
  await page.locator('#formDept').selectOption('');
  await refused('Department is required');
  await page.locator('#formDept').selectOption('wifi');
  await refused('At least one field is required');
  const pick = await addQuestion(page, 'Which block', 'radio');
  for (const input of await pick.locator('.option-value').all()) await input.fill('');
  await refused('Field "Which block" needs at least one option');
  await pick.locator('.field-type').selectOption('grid_radio');
  for (const input of await pick.locator('.grid-row-value, .grid-col-value').all()) await input.fill('');
  await refused('Grid field "Which block" needs at least one row and one column');
  await pick.locator('.field-type').selectOption('text');
  await open(page, 'Form Settings');
  await page.getByLabel('Short URL Slug').fill('wifi-help');
  await refused('Slug already exists in short links');
  expect(await db("SELECT id FROM custom_forms WHERE title = 'Router survey'")).toEqual([]);
  expect((await db("SELECT target_url FROM short_links WHERE slug = 'wifi-help'"))[0].target_url).toBe('https://example.invalid/wifi');
});

test('a saved form is reopened, rearranged and saved again', async ({ staff, api, db }) => {
  const id = await make(api, 'foodAdmin', { title: 'Snack poll', fields: [
    { id: 'name', type: 'text', label: 'Name', required: true },
    { id: 'pick', type: 'select', label: 'Snack', options: ['Poha', 'Upma', 'Idli'] },
    { id: 'old', type: 'text', label: 'Old question' }
  ] });
  const page = await staff('foodAdmin', LIST);
  await listRow(page, 'Snack poll').getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByText('Edit Form').first()).toBeVisible();
  await open(page, 'Form Fields');
  await expect(cards(page)).toHaveCount(3);
  await cards(page).nth(2).getByTitle('Remove field').click();
  await cards(page).nth(1).getByTitle('Move up', { exact: true }).click();
  await cards(page).nth(0).getByTitle('Move Up', { exact: true }).nth(2).click();
  await cards(page).nth(0).getByTitle('Delete option').nth(2).click();
  await page.locator('#addSectionBtn').click();
  await cards(page).last().locator('.field-label').fill('Part two');
  await addQuestion(page, 'Rate the kitchen', 'rating');
  await save(page);
  await expect(page.getByText('Form saved successfully!').first()).toBeVisible();
  const [form] = await db('SELECT fields FROM custom_forms WHERE id = ?', [id]);
  const fields = typeof form.fields === 'string' ? JSON.parse(form.fields) : form.fields;
  expect(fields.map((f) => [f.label, f.type])).toEqual([['Snack', 'select'], ['Name', 'text'], ['Part two', 'section'], ['Rate the kitchen', 'rating']]);
  expect(fields[0].options).toEqual(['Poha', 'Idli']);
});

test('from the list a form is switched off, shared, copied and deleted with its answers', async ({ staff, api, db, context, stack }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = await make(api, 'foodAdmin', { title: 'Tea survey', slug: 'tea' });
  expect((await api('POST', `/admin/forms/public/${id}/submit`, { responses: { name: 'x' } })).status).toBe(201);
  const page = await staff('foodAdmin', LIST);
  const row = listRow(page, 'Tea survey');
  await expect(row).toContainText('Public');
  await expect(row.getByRole('cell', { name: '1', exact: true }).last()).toBeVisible();

  await row.getByRole('button', { name: /Link/ }).click();
  await expect(page.getByText(/link copied/).first()).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${stack.panel}/go/tea`);

  page.answer = false;
  await row.getByTitle(/toggle status/).click();
  await expect(row).toContainText('active', { ignoreCase: true });
  await row.getByTitle(/toggle status/).click();
  await expect(row).toContainText('inactive', { ignoreCase: true });
  expect((await stored(db, 'Tea survey')).status).toBe('inactive');
  expect((await api('POST', `/admin/forms/public/${id}/submit`, { responses: { name: 'late' } })).status).toBe(404);

  await row.getByRole('button', { name: /Clone/ }).click();
  await expect(listRow(page, 'Tea survey (Copy)')).toContainText('inactive', { ignoreCase: true });
  expect((await stored(db, 'Tea survey (Copy)')).dept_name).toBe('food');

  const original = page.locator('#formsBody tr').filter({ hasText: 'Tea survey' }).filter({ hasNotText: '(Copy)' });
  page.answer = false;
  await original.getByRole('button', { name: /Delete/ }).click();
  await expect(original).toBeVisible();
  await original.getByRole('button', { name: /Delete/ }).click();
  await expect(original).toHaveCount(0);
  expect(await db('SELECT id FROM custom_form_responses WHERE form_id = ?', [id])).toEqual([]);
  expect(await db("SELECT slug FROM short_links WHERE slug = 'tea'")).toEqual([]);
});

test('each team sees and changes only its own forms, unless it was shared with them', async ({ staff, api, db }) => {
  const id = await make(api, 'foodAdmin', { title: 'Food only' });
  await make(api, 'foodAdmin', { title: 'Food and WiFi', secondary_depts: ['wifi'] });
  const page = await staff('wifiAdmin', LIST);
  await expect(listRow(page, 'Food and WiFi')).toBeVisible();
  await expect(listRow(page, 'Food only')).toHaveCount(0);
  for (const [method, path] of [['GET', `/${id}`], ['PUT', `/${id}`], ['DELETE', `/${id}`], ['GET', `/${id}/responses`], ['POST', `/${id}/clone`]]) {
    expect((await api(method, `/admin/forms${path}`, method === 'PUT' ? { title: 'taken' } : null, 'wifiAdmin')).status, `${method} ${path}`).toBe(403);
  }
  expect((await api('POST', '/admin/forms', { title: 'x', dept_name: 'food', fields: [{ id: 'a', type: 'text', label: 'A' }] }, 'wifiAdmin')).status).toBe(403);
  expect((await api('GET', '/admin/forms', null, 'gateAdmin')).status).toBe(401);
  expect((await stored(db, 'Food only')).status).toBe('active');
});

test('an Utsav form is tied to the Utsavs that were ticked', async ({ staff, stack, db }) => {
  const page = await blankForm(staff, stack, 'utsavAdmin');
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill('Utsav seva');
  await page.locator('#formDept').selectOption('utsav');
  const events = page.locator('.dept-event-cb');
  await expect(events.first()).toBeVisible();
  await events.nth(0).check();
  await events.nth(1).check();
  const ticked = [await events.nth(0).getAttribute('value'), await events.nth(1).getAttribute('value')].map(Number);
  await addQuestion(page, 'Seva', 'text');
  await save(page);
  await expect(page.getByText(/Form (created|saved) successfully/).first()).toBeVisible();
  const form = await stored(db, 'Utsav seva');
  expect(form.event_id).toBe(ticked[0]);
  expect(typeof form.event_ids === 'string' ? JSON.parse(form.event_ids) : form.event_ids).toEqual(ticked);
  await page.reload();
  await open(page, 'Form Settings');
  await expect(page.locator('.dept-event-cb:checked')).toHaveCount(2);
});

test('an unsaved form is offered back after the page is closed, or thrown away', async ({ staff }) => {
  const page = await staff('foodAdmin', BUILD);
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill('Half done');
  await addQuestion(page, 'Draft question', 'text');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('form_builder_draft'))).toContain('Draft question');
  await page.reload();
  await page.getByRole('button', { name: 'Restore Draft' }).click();
  await open(page, 'Form Settings');
  await expect(page.getByLabel('Form Title')).toHaveValue('Half done');
  await expect(cards(page).locator('.field-label')).toHaveValue('Draft question');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('form_builder_draft'))).toContain('Half done');
  await page.reload();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('button', { name: 'Restore Draft' })).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('form_builder_draft'))).toBeNull();
});

test('a phone-number form keeps the list of numbers that may answer it', async ({ staff, api, db }) => {
  const id = await make(api, 'foodAdmin', { title: 'Cooks only', isPublic: false, authType: 'mobno' });
  const page = await staff('foodAdmin', `${BUILD}?id=${id}`);
  await open(page, 'Form Settings');
  await page.getByRole('button', { name: /Allowed Phone Numbers/ }).click();
  await page.locator('#allowlistDeptSelect').selectOption({ index: 1 });
  await page.locator('#allowlistMobInput').fill('5000000102');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await db('SELECT mobno FROM custom_form_otp_allowlist WHERE form_id = ?', [id])).map((r) => r.mobno)).toEqual(['5000000102']);
  const send = (mobno) => api('POST', `/admin/forms/public/${id}/submit`, { mobno, responses: { name: 'x' } });
  expect((await send('5000000101')).status).toBe(403);
  expect((await send('5000000102')).status).toBe(201);
});

test('numbers added while a form is first made are kept with it', async ({ staff, stack, db }) => {
  test.fail(true, 'known: phone numbers added to the allowed list before a new form is first saved are silently thrown away, so anyone registered can answer it');
  const page = await blankForm(staff, stack, 'foodAdmin');
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill('Closed list');
  await page.locator('#formDept').selectOption('food');
  await page.getByLabel('Access Type').selectOption('mobno');
  await page.getByRole('button', { name: /Allowed Phone Numbers/ }).click();
  await page.locator('#allowlistDeptSelect').selectOption({ index: 1 });
  await page.locator('#allowlistMobInput').fill('5000000102');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await addQuestion(page, 'Name', 'text');
  await save(page);
  await expect(page.getByText(/Form (created|saved) successfully/).first()).toBeVisible();
  const { id } = await stored(db, 'Closed list');
  expect(await db('SELECT mobno FROM custom_form_otp_allowlist WHERE form_id = ?', [id])).toHaveLength(1);
});

test('the first new form of the day can be saved', async ({ staff }) => {
  test.fail(true, 'known: on a fresh Create New Form page the Save Form button stays greyed out whatever is typed, until the page is reloaded');
  const page = await staff('foodAdmin', LIST);
  await page.getByRole('link', { name: 'Create New Form' }).click();
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill('First form');
  await page.getByLabel('Primary Department').selectOption('food');
  await addQuestion(page, 'Name', 'text');
  await expect(page.locator('#saveFormBtn')).toBeEnabled({ timeout: 2000 });
});

test('a follow-up question is asked only of those it is meant for', async ({ staff, stack, db }) => {
  test.fail(true, 'known: a show-only-if rule set while first writing the questions is saved against the wrong question, so the follow-up is asked whatever the answer');
  const page = await blankForm(staff, stack, 'foodAdmin');
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill('Follow up');
  await page.locator('#formDept').selectOption('food');
  await addQuestion(page, 'Jain food?', 'radio', { options: ['Yes', 'No'] });
  const why = await addQuestion(page, 'Why not', 'text');
  await why.getByLabel('Show this field based on logic').check();
  await why.locator('.logic-depends-on').selectOption({ label: 'Jain food?' });
  await why.locator('.logic-value').fill('No');
  await save(page);
  await expect(page.getByText(/successfully/).first()).toBeVisible();
  const { id } = await stored(db, 'Follow up');
  await page.goto(`${stack.panel}/admin/forms/view.html?id=${id}`);
  await expect(page.getByText('Jain food?')).toBeVisible();
  await expect(page.getByText('Why not')).toBeHidden({ timeout: 3000 });
  await page.getByLabel('Yes', { exact: true }).check();
  await page.waitForFunction(() => !window.jQuery(':animated').length);
  await expect(page.getByText('Why not'), 'not asked of someone who said Yes').toBeHidden({ timeout: 100 });
  await page.getByLabel('No', { exact: true }).check();
  await expect(page.getByText('Why not')).toBeVisible({ timeout: 3000 });
});
