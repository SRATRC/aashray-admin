// Forms, the deeper tools: answer rules, event dates, preview and drafts, and the richer questions members see.
import { test, expect, saw } from '../test.mjs';

test.beforeEach(async ({ db, watched }) => {
  for (const name of ['food', 'utsav']) {
    await db("INSERT IGNORE INTO departments (dept_name, dept_head, dept_email, updatedBy, createdAt, updatedAt) VALUES (?, 'Head', 'head@example.invalid', 'test', NOW(), NOW())", [name]);
  }
});

const BUILD = '/admin/forms/create.html';
const cards = (page) => page.locator('#fieldsContainer .field-card');
// An old draft is offered and thrown away, so the builder starts clean.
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
const settings = async (page, title, dept) => {
  await open(page, 'Form Settings');
  await page.getByLabel('Form Title').fill(title);
  await page.getByLabel('Primary Department').selectOption(dept);
};
const addQuestion = async (page, label, type) => {
  await open(page, 'Form Fields');
  await page.locator('#addFieldBtn').click();
  const card = cards(page).last();
  await card.locator('.field-type').selectOption(type);
  await card.locator('.field-label').fill(label);
  return card;
};
const save = async (page) => {
  await page.locator('#saveFormBtn').click();
  await expect(page).toHaveURL(/create\.html\?id=\d+/);
  return Number(new URL(page.url()).searchParams.get('id'));
};
const parsed = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const answers = async (db, id) => (await db('SELECT responses FROM custom_form_responses WHERE form_id = ? ORDER BY id', [id])).map((r) => parsed(r.responses));
const show = (page, stack, id) => page.goto(`${stack.panel}/admin/forms/view.html?id=${id}`);
// The member gets a tab of their own; the builder's tab asks before it lets anyone leave.
const asMember = async (builder, stack, id) => {
  const tab = await builder.context().newPage();
  await show(tab, stack, id);
  return tab;
};
const submit = (page) => page.getByRole('button', { name: 'Submit Response' }).click();
const make = async (api, extra) => {
  const made = await api('POST', '/admin/forms', { title: 'Seva days', dept_name: 'food', isPublic: true, authType: 'public', status: 'active', ...extra }, 'admin');
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.data.id;
};

test('answer rules set in the builder are enforced on the person filling the form', async ({ staff, stack, db }) => {
  let page = await blankForm(staff, stack, 'foodAdmin');
  await settings(page, 'Rules', 'food');
  const rule = async (label, type, category, { name, first, second, message, preset } = {}) => {
    const card = await addQuestion(page, label, type);
    if (type === 'checkbox') {
      await card.getByRole('button', { name: 'Add Option' }).click();
      for (const [i, value] of ['Mon', 'Tue', 'Wed'].entries()) {
        if ((await card.locator('.option-value').count()) <= i) await card.getByRole('button', { name: 'Add Option' }).click();
        await card.locator('.option-value').nth(i).fill(value);
      }
    }
    await card.getByText('Validation Rules (Optional)').click();
    await card.locator('.validation-category').selectOption(category);
    if (name) await card.locator('.validation-rule').selectOption(name);
    if (preset) await card.getByRole('link', { name: preset }).click();
    if (first) await card.locator('.validation-param-1').fill(first);
    if (second) await card.locator('.validation-param-2').fill(second);
    if (message) await card.locator('.validation-error-msg').fill(message);
  };
  await rule('Group size', 'text', 'number', { name: 'between', first: '2', second: '10', message: 'Between 2 and 10 only' });
  await rule('PIN', 'text', 'regex', { preset: '6-digit PIN' });
  await rule('About you', 'textarea', 'length', { name: 'max_char_count', first: '10', message: 'Keep it short' });
  await rule('Days', 'checkbox', 'checkbox', { name: 'select_at_least', first: '2', message: 'Pick two days' });
  const id = await save(page);

  page = await asMember(page, stack, id);
  await page.getByLabel('Group size').fill('50');
  await page.getByLabel('PIN').fill('12');
  await page.getByLabel('About you').fill('far far too long');
  await page.getByLabel('Mon').check();
  await submit(page);
  for (const message of ['Between 2 and 10 only', 'Must be a 6-digit PIN code', 'Keep it short', 'Pick two days']) {
    await expect(page.getByText(message).first()).toBeVisible();
  }
  expect(await answers(db, id)).toEqual([]);
  await page.getByLabel('Group size').fill('4');
  await page.getByLabel('PIN').fill('400001');
  await page.getByLabel('About you').fill('short');
  await page.getByLabel('Tue').check();
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  expect(await answers(db, id)).toEqual([{ group_size: '4', pin: '400001', about_you: 'short', days: ['Mon', 'Tue'] }]);
});

test('a date question only takes dates inside its limits', async ({ staff, stack, db }) => {
  let page = await blankForm(staff, stack, 'foodAdmin');
  await settings(page, 'Arrival', 'food');
  const card = await addQuestion(page, 'Arriving', 'date');
  await card.getByText('Date Constraints (Optional)').click();
  await card.locator('.date-min-type').selectOption('fixed');
  await card.locator('.date-min-fixed').fill('2031-03-05');
  await card.locator('.date-max-type').selectOption('today');
  await expect(card.locator('.date-max-fixed')).toBeHidden();
  await card.locator('.date-max-type').selectOption('fixed');
  await card.locator('.date-max-fixed').fill('2031-03-09');
  const id = await save(page);
  page = await asMember(page, stack, id);
  const date = page.getByLabel('Arriving');
  await expect(date).toHaveAttribute('min', '2031-03-05');
  await expect(date).toHaveAttribute('max', '2031-03-09');
  await date.fill('2031-03-20');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeHidden();
  await date.fill('2031-03-07');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  expect(await answers(db, id)).toEqual([{ arriving: '2031-03-07' }]);
});

test('the dates of an Utsav fill the rows and choices of a question', async ({ staff, stack, db }) => {
  await db("UPDATE utsav_db SET start_date = '2031-03-01', end_date = '2031-03-03' WHERE id = 1");
  const page = await blankForm(staff, stack, 'utsavAdmin');
  await settings(page, 'Volunteer nights', 'utsav');
  const nights = await addQuestion(page, 'Nights', 'grid_radio');
  await nights.getByRole('button', { name: 'Fill Dates' }).first().click();
  await saw(page, /Please select at least one event/);
  await open(page, 'Form Settings');
  await page.locator('.dept-event-cb[value="1"]').check();
  await open(page, 'Form Fields');
  await nights.getByRole('button', { name: 'Fill Dates' }).first().click();
  await nights.locator('.grid-col-value').first().fill('Yes');
  const arrive = await addQuestion(page, 'Arrive on', 'radio');
  await arrive.getByRole('button', { name: 'Fill Event Dates' }).click();
  const id = await save(page);
  const [form] = await db('SELECT fields FROM custom_forms WHERE id = ?', [id]);
  const dates = ['1st Mar', '2nd Mar', '3rd Mar'];
  expect(parsed(form.fields).find((f) => f.id === 'nights').rows).toEqual(dates);
  expect(parsed(form.fields).find((f) => f.id === 'arrive_on').options).toEqual(dates);
});

test('the description can be formatted and linked, and a table given more rows', async ({ staff, stack, db }) => {
  const page = await blankForm(staff, stack, 'foodAdmin');
  await settings(page, 'Fancy', 'food');
  const description = page.getByLabel('Description').first();
  await description.fill('plates');
  await description.selectText();
  await page.getByTitle('Bold', { exact: true }).click();
  await expect(description).toHaveValue('<b>plates</b>');
  await description.selectText();
  page.answer = 'https://example.invalid/menu';
  await page.getByTitle('Insert Link').dispatchEvent('click'); // an icon-only button
  await expect(description).toHaveValue('<a href="https://example.invalid/menu" target="_blank"><b>plates</b></a>');
  const table = await addQuestion(page, 'Seats', 'grid_radio');
  const rows = await table.locator('.grid-row-value').count();
  const columns = await table.locator('.grid-col-value').count();
  await table.getByRole('button', { name: 'Add Row' }).click();
  await table.getByRole('button', { name: 'Add Column' }).click();
  await expect(table.locator('.grid-row-value')).toHaveCount(rows + 1);
  await expect(table.locator('.grid-col-value')).toHaveCount(columns + 1);
  for (const [i, box] of (await table.locator('.grid-row-value').all()).entries()) await box.fill(`Row ${i}`);
  for (const [i, box] of (await table.locator('.grid-col-value').all()).entries()) await box.fill(`Col ${i}`);
  const id = await save(page);
  const [form] = await db('SELECT fields FROM custom_forms WHERE id = ?', [id]);
  expect(parsed(form.fields)[parsed(form.fields).length - 1].rows).toHaveLength(rows + 1);
  const member = await asMember(page, stack, id);
  await expect(member.getByRole('link', { name: 'plates' })).toHaveAttribute('href', 'https://example.invalid/menu');
});

test('choosing Vendor Registration lays out the standard vendor questions', async ({ staff, stack }) => {
  const page = await blankForm(staff, stack, 'utsavAdmin');
  await settings(page, 'Vendors', 'utsav');
  await page.getByLabel('Form Category').selectOption('vendor');
  await open(page, 'Form Fields');
  await expect(cards(page)).toHaveCount(6);
  const labels = await cards(page).locator('.field-label').evaluateAll((inputs) => inputs.map((i) => i.value || i.placeholder));
  expect(labels).toContain('Name Of Department');
  expect(labels).toContain('Kitchen Type');
});

test('a form can be previewed without saving, and an unsaved draft comes back', async ({ staff, stack, db }) => {
  const page = await blankForm(staff, stack, 'foodAdmin');
  await settings(page, 'Draft one', 'food');
  await page.getByLabel('Description').first().fill('Bring <b>plates</b>');
  await addQuestion(page, 'Your name', 'text');
  const [preview] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Preview Form' }).last().click()]);
  await expect(preview.getByRole('heading', { name: 'Draft one' })).toBeVisible();
  await expect(preview.getByLabel('Your name')).toBeVisible();
  await preview.close();
  expect(await db("SELECT id FROM custom_forms WHERE title = 'Draft one'")).toEqual([]);

  await expect.poll(() => page.evaluate(() => localStorage.getItem('form_builder_draft') || ''), { timeout: 20_000 }).toContain('Draft one');
  const again = await staff('foodAdmin', BUILD);
  await again.getByRole('button', { name: 'Restore Draft' }).click();
  await open(again, 'Form Settings');
  await expect(again.getByLabel('Form Title')).toHaveValue('Draft one');
  await open(again, 'Form Fields');
  await expect(cards(again).last().locator('.field-label')).toHaveValue('Your name');
});

test('allowed numbers can be filled in later, changed and removed', async ({ staff, stack, api, db }) => {
  const id = await make(api, { isPublic: false, authType: 'mobno', fields: [{ id: 'name', type: 'text', label: 'Name' }] });
  await api('POST', `/admin/forms/${id}/allowlist`, { entries: [{ mobno: null, department: 'Kitchen' }, { mobno: '5000000101', department: 'Decor' }] }, 'admin');
  const list = () => db('SELECT department, mobno FROM custom_form_otp_allowlist WHERE form_id = ? ORDER BY department', [id]);
  const page = await staff('foodAdmin', `${BUILD}?id=${id}`);
  await open(page, 'Form Settings');
  await page.getByRole('button', { name: /Allowed Phone Numbers/ }).click();
  const row = (department) => page.locator('#allowlistTableBody tr').filter({ hasText: department });
  await row('Kitchen').getByPlaceholder('10-digit no.').fill('123');
  await row('Kitchen').getByRole('button', { name: 'Save' }).click();
  await saw(page, /valid 10-digit mobile number/);
  await row('Kitchen').getByPlaceholder('10-digit no.').fill('5000000102');
  await row('Kitchen').getByRole('button', { name: 'Save' }).click();
  await expect(row('Kitchen')).toContainText('1000000102');
  await expect.poll(list).toContainEqual({ department: 'Kitchen', mobno: '5000000102' });
  await row('Kitchen').locator('a').dispatchEvent('click'); // the pencil is an icon-only link
  await row('Kitchen').getByPlaceholder('10-digit no.').fill('5000000105');
  await row('Kitchen').getByRole('button', { name: 'Update' }).click();
  await expect.poll(list).toContainEqual({ department: 'Kitchen', mobno: '5000000105' });
  await row('Decor').getByTitle('Remove').click();
  await expect(row('Decor')).toHaveCount(0);
  await expect.poll(list).toEqual([{ department: 'Kitchen', mobno: '5000000105' }]);
});

test('a two-page form with tables: fill a whole column at once, clear it, go back', async ({ page, stack, api, db }) => {
  const rows = ['1st Mar', '2nd Mar'];
  const id = await make(api, { showProgressBar: true, fields: [
    { id: 'meals', type: 'grid_checkbox', label: 'Meals', rows, columns: ['Lunch', 'Dinner'] },
    { id: 'stay', type: 'grid_radio', label: 'Stay', rows, columns: ['Yes', 'No'] },
    { id: 'two', type: 'section', label: 'Numbers' },
    { id: 'people', type: 'grid_number', label: 'People', rows, columns: ['Adults'] }
  ] });
  await show(page, stack, id);
  const meals = page.locator('.field-group').filter({ hasText: 'Meals' });
  const stay = page.locator('.field-group').filter({ hasText: 'Stay' });
  await meals.getByRole('columnheader', { name: /Lunch/ }).click();
  await expect(meals.locator('input:checked')).toHaveCount(2);
  await meals.getByRole('columnheader', { name: /Lunch/ }).click();
  await expect(meals.locator('input:checked')).toHaveCount(0);
  await stay.getByRole('columnheader', { name: /Yes/ }).click();
  await expect(stay.getByRole('columnheader', { name: /Yes/ })).toContainText('Deselect all');
  await stay.getByRole('button', { name: 'Clear all selections' }).click();
  await expect(stay.locator('input:checked')).toHaveCount(0);
  const one = stay.locator('input[value="No"]').first();
  await one.check();
  await one.click(); // a second click takes the answer away
  await expect(one).not.toBeChecked();
  await stay.getByRole('columnheader', { name: /No/ }).click();
  await meals.getByRole('columnheader', { name: /Dinner/ }).click();

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await page.getByPlaceholder('Set all').fill('3');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  const [given] = await answers(db, id);
  expect(given.meals).toEqual({ '1st Mar': ['Dinner'], '2nd Mar': ['Dinner'] });
  expect(given.stay).toEqual({ '1st Mar': 'No', '2nd Mar': 'No' });
  expect(JSON.stringify(given.people)).toMatch(/3.*3/);
});

test('a host lists their guests by phone number, picking one from contacts', async ({ page, stack, api, db }) => {
  await page.addInitScript(() => {
    window.ContactsManager = class {};
    navigator.contacts = { select: async () => [{ tel: ['+91 50000 00102'] }] };
  });
  const id = await make(api, { fields: [
    { id: 'guest_capacity_count', type: 'number', label: 'Guests you can accommodate', max: 4 },
    { id: 'guests_list', type: 'guest_list', label: 'List of guests' }
  ] });
  await show(page, stack, id);
  await expect(page.getByText('Select number of mumukshus above')).toBeVisible();
  await page.getByRole('button', { name: '2', exact: true }).click();
  await expect(page.getByPlaceholder('Enter 10-digit Mobile Number')).toHaveCount(2);
  const first = page.locator('.guest-card').nth(0);
  await first.getByPlaceholder('Enter 10-digit Mobile Number').fill('12345');
  await first.getByTitle('Pick from Phone Contacts').click();
  await expect(first.getByPlaceholder('Enter 10-digit Mobile Number')).toHaveValue('5000000102');
  await expect(first).toContainText(/Dev /);
  await page.getByRole('button', { name: '1', exact: true }).click();
  await expect(page.getByPlaceholder('Enter 10-digit Mobile Number')).toHaveCount(1);
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  expect(JSON.stringify(await answers(db, id))).toContain('5000000102');
});

test('a member sees only the dates of the Utsav package they bought', async ({ page, stack, api, db }) => {
  await db("UPDATE utsav_db SET start_date = '2031-03-01', end_date = '2031-03-03' WHERE id = 1");
  await db("UPDATE utsav_packages_db SET start_date = '2031-03-02', end_date = '2031-03-03' WHERE id = 2");
  await db("UPDATE utsav_booking SET packageid = 2 WHERE cardno = '1000000114'");
  const [{ mobno }] = await db("SELECT mobno FROM card_db WHERE cardno = '1000000114'");
  const id = await make(api, { isPublic: false, authType: 'mobno', event_ids: [1], fields: [
    { id: 'tapp', type: 'text', label: 'Your tapp' },
    { id: 'seva', type: 'grid_radio', label: 'Seva', rows: ['1st Mar', '2nd Mar', '3rd Mar'], columns: ['Yes', 'No'] }
  ], title: 'Paarna seva' });
  await show(page, stack, id);
  await page.locator('#input_mobno').fill(String(mobno));
  await expect(page.getByText('Registered to: Hetal Desai')).toBeVisible();
  await expect(page.getByText(/Registered for: Last Two Days/)).toBeVisible();
  await expect(page.getByRole('row', { name: /1st Mar/ })).toBeHidden();
  await expect(page.getByRole('row', { name: /2nd Mar/ })).toBeVisible();

  // the fasting answer says straight away whether a Paarna place is sure
  await page.getByLabel('Your tapp').fill('2 upvaas');
  await expect(page.getByText('will be reviewed and confirmed')).toBeVisible();
  await page.getByLabel('Your tapp').fill('6 upvaas, 2 ekasna');
  await expect(page.getByText('Eligible for Paarna at Research Centre')).toBeVisible();
});
