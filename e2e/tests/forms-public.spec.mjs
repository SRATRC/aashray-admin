// The public form page: a member or an outsider fills a form in, proves who they are, and comes back to it.
import { test, expect } from '../test.mjs';

test.beforeEach(async ({ db, watched }) => {
  await db("INSERT IGNORE INTO departments (dept_name, dept_head, dept_email, updatedBy, createdAt, updatedAt) VALUES ('food', 'Head', 'head@example.invalid', 'test', NOW(), NOW())");
});

const make = async (api, extra) => {
  const made = await api('POST', '/admin/forms', { title: 'Seva days', dept_name: 'food', isPublic: true, authType: 'public', status: 'active', fields: [{ id: 'name', type: 'text', label: 'Your name', required: true }], ...extra }, 'foodAdmin');
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.data.id;
};
const show = (page, stack, id, more = '') => page.goto(`${stack.panel}/admin/forms/view.html?id=${id}${more}`);
const answers = async (db, id) =>
  (await db('SELECT cardno, email, responses FROM custom_form_responses WHERE form_id = ? ORDER BY id', [id])).map((r) => ({ ...r, responses: typeof r.responses === 'string' ? JSON.parse(r.responses) : r.responses }));
const submit = (page) => page.getByRole('button', { name: /Submit Response|Update Response/ }).click();
const otpFor = async (sent) => {
  await expect.poll(async () => (await sent()).whatsapp.filter((m) => m.template === 'coordinator_login_otp').length).toBeGreaterThan(0);
  return (await sent()).whatsapp.filter((m) => m.template === 'coordinator_login_otp').at(-1).text[0];
};

test('a visitor fills a form over two pages and is checked before it is taken', async ({ page, stack, api, db }) => {
  const id = await make(api, { confirmationMessage: 'See you in the kitchen.', showSubmitAnother: true, fields: [
    { id: 'name', type: 'text', label: 'Your name', required: true },
    { id: 'age', type: 'number', label: 'Age', required: true, min: 18, max: 80 },
    { id: 'jain', type: 'radio', label: 'Jain food?', options: ['Yes', 'No'], required: true },
    { id: 'why', type: 'text', label: 'Why not', conditions: [{ fieldId: 'jain', operator: 'equals', value: 'No' }] },
    { id: 'two', type: 'section', label: 'Your days', nextAction: 'next' },
    { id: 'days', type: 'checkbox', label: 'Days', options: ['Saturday', 'Sunday'], required: true },
    { id: 'slot', type: 'select', label: 'Slot', options: ['Morning', 'Evening'] },
    { id: 'joy', type: 'rating', label: 'How was last time' }
  ] });
  await show(page, stack, id);
  await expect(page.getByText(/Page 1 of 2/)).toBeVisible();
  await expect(page.getByText('Why not')).toBeHidden();
  const next = page.getByRole('button', { name: 'Next' });
  await next.click();
  await expect(page.getByText(/Page 1 of 2/)).toBeVisible();
  await page.getByLabel(/Your name/).fill(Array(25).fill('very').join(' '));
  await expect(page.getByText('20/20 words')).toBeVisible();
  await page.getByLabel(/Your name/).fill('Visitor One');
  await page.getByLabel(/^Age/).fill('12');
  await page.getByLabel('No', { exact: true }).check();
  await expect(page.getByLabel(/Why not/)).toBeVisible();
  await page.getByLabel(/Why not/).fill('travelling');
  await page.getByLabel('Yes', { exact: true }).check();
  await expect(page.getByLabel(/Why not/)).toBeHidden();
  await page.getByLabel(/^Age/).fill('34');
  await next.click();
  await expect(page.getByText(/Page 2 of 2/)).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByLabel(/Your name/)).toHaveValue('Visitor One');
  await next.click();

  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeHidden();
  await page.getByLabel('Sunday').check();
  await page.getByLabel(/^Slot/).selectOption('Evening');
  await page.locator('.star-rating .star').nth(3).click();
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  await expect(page.getByText('See you in the kitchen.')).toBeVisible();
  const [saved] = await answers(db, id);
  expect(saved.responses).toMatchObject({ name: 'Visitor One', jain: 'Yes', days: ['Sunday'], slot: 'Evening' });
  expect(String(saved.responses.age)).toBe('34');
  expect(String(saved.responses.joy)).toBe('4');
  expect(saved.responses.why || '').toBe('');

  await page.getByText(/Submit another response/).click();
  await expect(page.getByLabel(/Your name/)).toHaveValue('');
});

test('grids are filled in and sent', async ({ page, stack, api, db }) => {
  const id = await make(api, { fields: [
    { id: 'meals', type: 'grid_radio', label: 'Meals', rows: ['Mon', 'Tue'], columns: ['Come', 'Skip'], required: true },
    { id: 'extra', type: 'grid_checkbox', label: 'Extras', rows: ['Mon'], columns: ['Tea', 'Milk'] },
    { id: 'count', type: 'grid_number', label: 'Plates', rows: ['Mon', 'Tue'], columns: ['Lunch'] }
  ] });
  await show(page, stack, id);
  await page.locator('th.grid-col-quickfill', { hasText: 'Skip' }).first().click();
  await page.locator('input[name^="response_meals"][value="Come"], input[name^="meals"][value="Come"]').first().check();
  await page.getByRole('row', { name: 'Mon' }).getByRole('checkbox').nth(1).check();
  await page.locator('#input_count_0_0').fill('3');
  await page.locator('#input_count_1_0').fill('2');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  const [{ responses }] = await answers(db, id);
  expect(JSON.stringify(responses.meals)).toContain('Come');
  expect(JSON.stringify(responses.meals)).toContain('Skip');
  expect(JSON.stringify(responses.extra)).toContain('Milk');
  expect(JSON.stringify(responses.count)).toMatch(/3.*2/);
});

test('a member proves who they are with their card, edits their answer and keeps one entry', async ({ page, stack, api, db }) => {
  const id = await make(api, { isPublic: false, authType: 'cardno', allowEdit: true });
  await show(page, stack, id);
  await page.getByLabel(/Card Number/).fill('9999999999');
  await page.getByLabel(/Your name/).fill('Someone');
  await submit(page);
  await expect(page.getByText(/Invalid card number|not registered/i).first()).toBeVisible();
  expect(await answers(db, id)).toEqual([]);

  await page.getByLabel(/Card Number/).fill('1000000102');
  await expect(page.getByText('Dev', { exact: false }).first()).toBeVisible();
  await page.getByLabel(/Your name/).fill('Dev first');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();

  await show(page, stack, id);
  await page.getByLabel(/Card Number/).fill('1000000102');
  await expect(page.getByLabel(/Your name/)).toHaveValue('Dev first');
  await page.getByLabel(/Your name/).fill('Dev changed');
  await submit(page);
  await expect(page.getByText(/Response (Updated|Submitted)!/)).toBeVisible();
  expect(await answers(db, id)).toMatchObject([{ cardno: '1000000102', responses: { name: 'Dev changed' } }]);

  const other = await api('POST', `/admin/forms/public/${id}/responses/${(await db('SELECT id FROM custom_form_responses WHERE form_id = ?', [id]))[0].id}`, { cardno: '1000000101', responses: { name: 'taken over' } });
  expect(other.status).toBe(403);
});

test('one press or two, a member\'s answer is taken once', async ({ page, stack, api, db }) => {
  const id = await make(api, {});
  await show(page, stack, id);
  await page.getByLabel(/Your name/).fill('Twice');
  await page.getByRole('button', { name: 'Submit Response' }).dblclick();
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  expect(await answers(db, id)).toHaveLength(1);
});

test('a form that is closed, full, switched off or already answered says so', async ({ page, stack, api, db }) => {
  const closed = await make(api, { title: 'Old', expiresAt: '2020-01-01T00:00:00+05:30', closeMessage: 'We stopped taking names.' });
  await show(page, stack, closed);
  await expect(page.getByText('Form Closed')).toBeVisible();
  await expect(page.getByText('We stopped taking names.')).toBeVisible();
  expect((await api('POST', `/admin/forms/public/${closed}/submit`, { responses: { name: 'late' } })).status).toBe(403);

  const full = await make(api, { title: 'Small', maxResponses: 1 });
  await api('POST', `/admin/forms/public/${full}/submit`, { responses: { name: 'first' } });
  await show(page, stack, full);
  await expect(page.getByText('Form Closed')).toBeVisible();
  expect((await api('POST', `/admin/forms/public/${full}/submit`, { responses: { name: 'second' } })).status).toBe(403);
  expect(await answers(db, full)).toHaveLength(1);

  const once = await make(api, { title: 'Once', limitOneResponse: true });
  await show(page, stack, once);
  await page.getByLabel(/Your name/).fill('Me');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Already Submitted' })).toBeVisible();
});

test('an outsider signs in with a one-time code; a wrong code or an unlisted number is refused', async ({ page, stack, api, db, sent }) => {
  const id = await make(api, { isPublic: false, authType: 'mobno', requireOtp: true });
  await api('POST', `/admin/forms/${id}/allowlist`, { entries: [{ mobno: '5000000102', department: 'Kitchen' }] }, 'foodAdmin');
  expect((await api('POST', `/admin/forms/public/${id}/submit`, { mobno: '5000000102', responses: { name: 'no code' } })).status).toBeGreaterThanOrEqual(400);

  await show(page, stack, id);
  await expect(page.getByText('Sign In with Mobile Number')).toBeVisible();
  await expect(page.getByLabel(/Your name/)).toBeHidden();
  const number = page.locator('#input_mobno');
  await number.fill('1234512345');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText(/not registered/i).first()).toBeVisible();
  await number.fill('5000000101');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText(/not authorized/i).first()).toBeVisible();
  expect((await sent()).whatsapp).toEqual([]);

  await number.fill('5000000102');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  const code = await otpFor(sent);
  await page.locator('#input_otp').fill(code === '000000' ? '111111' : '000000');
  await expect(page.getByText(/Invalid OTP/i).first()).toBeVisible();
  await page.locator('#input_otp').fill(code);
  await expect(page.getByText('Signed in as:')).toBeVisible();
  // signing out hides the form until a new code is given
  await page.getByRole('button', { name: 'Sign Out' }).click();
  await expect(page.getByLabel(/Your name/)).toBeHidden();
  await number.fill('5000000102');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect.poll(async () => (await sent()).whatsapp.filter((m) => m.template === 'coordinator_login_otp').length).toBe(2);
  await page.locator('#input_otp').fill(await otpFor(sent));
  await expect(page.getByText('Signed in as:')).toBeVisible();
  await page.getByLabel(/Your name/).fill('Dev by phone');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  expect(await answers(db, id)).toMatchObject([{ cardno: '1000000102', responses: { name: 'Dev by phone' } }]);
});

test('an answer can be saved half way, come back later, and be mailed to the person', async ({ page, stack, api, db, sent }) => {
  const id = await make(api, {});
  await show(page, stack, id);
  await page.getByLabel('Save my progress').check();
  await page.locator('#saveProgressEmail').fill('visitor@example.invalid');
  await page.getByLabel(/Your name/).fill('Half way');
  await expect.poll(async () => JSON.stringify(await db('SELECT responses FROM custom_form_drafts WHERE form_id = ?', [id]))).toContain('Half way');

  await page.reload();
  await page.getByLabel('Save my progress').check();
  await page.locator('#saveProgressEmail').fill('visitor@example.invalid');
  await page.locator('#saveProgressEmail').blur();
  await expect(page.getByLabel(/Your name/)).toHaveValue('Half way');

  await page.getByLabel('Email me a copy of my response').check();
  await page.locator('#emailCopyEmail').fill('visitor@example.invalid');
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  await expect.poll(async () => (await sent()).email.map((m) => m.subject)).toContainEqual(expect.stringMatching(/Your.response.to/));
  const mail = (await sent()).email.at(-1);
  expect(mail.to).toContain('visitor@example.invalid');
  expect(mail.body).toContain('Half way');
  expect(await db('SELECT id FROM custom_form_drafts WHERE form_id = ?', [id])).toEqual([]);
});

test('a failed send keeps what was typed and can be tried again', async ({ page, stack, api, db }) => {
  const id = await make(api, {});
  await show(page, stack, id);
  await page.getByLabel(/Your name/).fill('Patient');
  await stack.control('POST /network', { mode: 'down', match: '/submit' });
  await submit(page);
  await expect(page.getByText(/Network error|try again/i).first()).toBeVisible();
  await expect(page.getByLabel(/Your name/)).toHaveValue('Patient');
  await stack.control('POST /network', { mode: 'up' });
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible();
  expect(await answers(db, id)).toHaveLength(1);
});

test('a required question that is not asked does not stop the form being sent', async ({ page, stack, api, db }) => {
  test.fail(true, 'known: a required follow-up question that is hidden from the person is still demanded, so their form cannot be sent at all');
  const id = await make(api, { fields: [
    { id: 'jain', type: 'radio', label: 'Jain food?', options: ['Yes', 'No'], required: true },
    { id: 'why', type: 'text', label: 'Why not', required: true, conditions: [{ fieldId: 'jain', operator: 'equals', value: 'No' }] }
  ] });
  await show(page, stack, id);
  await page.getByLabel('Yes', { exact: true }).check();
  await expect(page.getByLabel(/Why not/)).toBeHidden();
  await submit(page);
  await expect(page.getByText('Response Submitted!')).toBeVisible({ timeout: 3000 });
  expect(await answers(db, id)).toHaveLength(1);
});

test('an answer changed through Edit Response is the one that is kept', async ({ page, stack, api, db }) => {
  test.fail(true, 'known: on the Edit Response page the old answers are put back just before sending, so the change is lost although it says Response Updated');
  const id = await make(api, { isPublic: false, authType: 'cardno', allowEdit: true });
  await show(page, stack, id);
  await page.getByLabel(/Card Number/).fill('1000000102');
  await page.getByLabel(/Your name/).fill('Dev first');
  await submit(page);
  await page.getByText('Edit Response').click();
  await expect(page.getByLabel(/Your name/)).toHaveValue('Dev first');
  await page.getByLabel(/Your name/).fill('Dev changed');
  await submit(page);
  await expect(page.getByText('Response Updated!')).toBeVisible();
  expect((await answers(db, id))[0].responses.name).toBe('Dev changed');
});
