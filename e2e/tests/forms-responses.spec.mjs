// Reading a form's answers: the table, filters, charts, Excel, removing one and chasing flat owners.
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

test.beforeEach(async ({ db, watched }) => {
  for (const name of ['food', 'room']) {
    await db("INSERT IGNORE INTO departments (dept_name, dept_head, dept_email, updatedBy, createdAt, updatedAt) VALUES (?, 'Head', 'head@example.invalid', 'test', NOW(), NOW())", [name]);
  }
});

const FIELDS = [
  { id: 'meal', type: 'radio', label: 'Meal', options: ['Poha', 'Upma'] },
  { id: 'days', type: 'checkbox', label: 'Days', options: ['Sat', 'Sun'] },
  { id: 'score', type: 'rating', label: 'Score' },
  { id: 'note', type: 'text', label: 'Note' },
  { id: 'when', type: 'date', label: 'Arriving' },
  { id: 'grid', type: 'grid_radio', label: 'Grid', rows: ['Mon'], columns: ['Come', 'Skip'] }
];
const make = async (api, extra = {}, role = 'foodAdmin') => {
  const made = await api('POST', '/admin/forms', { title: 'Meal poll', dept_name: 'food', isPublic: false, authType: 'cardno', status: 'active', fields: FIELDS, ...extra }, role);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.data.id;
};
const answer = async (api, id, cardno, responses) => expect((await api('POST', `/admin/forms/public/${id}/submit`, { cardno, responses })).status).toBeLessThan(300);
const three = async (api) => {
  const id = await make(api);
  await answer(api, id, '1000000101', { meal: 'Poha', days: ['Sat', 'Sun'], score: 5, note: 'less salt', when: '2027-03-10', grid: { Mon: 'Come' } });
  await answer(api, id, '1000000108', { meal: 'Upma', days: ['Sun'], score: 2, note: 'none' });
  await answer(api, id, '1000000119', { meal: 'Poha', score: 4, note: '<img src=x onerror=alert("hi")>' });
  return id;
};
const open = async (staff, id, role = 'foodAdmin') => staff(role, `/admin/forms/responses.html?id=${id}`);
const rows = (page) => page.locator('#responsesBody tr');
const excel = async (page, press) => {
  const [file] = await Promise.all([page.waitForEvent('download'), press()]);
  const book = XLSX.readFile(await file.path());
  return { name: file.suggestedFilename(), sheet: book.SheetNames[0], rows: XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' }) };
};
const exportAll = (page) => excel(page, () => page.getByRole('button', { name: /Export to Excel/ }).click());

test('answers are listed with who gave them, and unsafe text stays text', async ({ staff, api }) => {
  const id = await three(api);
  const page = await open(staff, id);
  await expect(page.locator('#metaCount')).toHaveText('3');
  await expect(rows(page)).toHaveCount(3);
  const asha = rows(page).filter({ hasText: '1000000101' });
  await expect(asha).toContainText('Mumbai');
  await expect(asha).toContainText('Sat, Sun');
  await expect(asha).toContainText('10 Mar 2027');
  await expect(asha).toContainText('less salt');
  const tricky = rows(page).filter({ hasText: '1000000119' });
  await expect(tricky).toContainText('O\'Neil <b>"Test"</b> & Co');
  await expect(tricky).toContainText('<img src=x');
  expect(page.dialogs).toEqual([]);
});

test('search and filters narrow the table and the Excel file alike', async ({ staff, api, db }) => {
  const id = await three(api);
  await db("UPDATE card_db SET center = 'Kolkata', res_status = 'GUEST' WHERE cardno = '1000000108'");
  const page = await open(staff, id);
  const all = await exportAll(page);
  expect([all.name, all.sheet, all.rows.length]).toEqual(['Meal_poll_responses.xlsx', 'Responses', 3]);
  expect(all.rows.find((r) => String(r['Card No']) === '1000000101')).toMatchObject({ Meal: 'Poha', Days: 'Sat, Sun', Score: expect.anything(), Note: 'less salt', Centre: 'Mumbai' });
  expect(String(all.rows.find((r) => String(r['Card No']) === '1000000101').Arriving)).toMatch(/10 Mar 2027/);
  expect(all.rows.find((r) => String(r['Card No']) === '1000000119').Name).toBe('O\'Neil <b>"Test"</b> & Co');

  await page.locator('#filterCentre').selectOption('Kolkata');
  await expect(rows(page)).toHaveCount(1);
  expect((await exportAll(page)).rows.map((r) => String(r['Card No']))).toEqual(['1000000108']);
  await page.getByRole('button', { name: /Reset/ }).click();
  await page.locator('#filterResStatus').selectOption('GUEST');
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole('button', { name: /Reset/ }).click();
  await page.locator('#searchQuery').fill('POHA');
  await expect(rows(page)).toHaveCount(2);
  await page.locator('#searchQuery').fill('nothing like this');
  await page.getByRole('button', { name: /Export to Excel/ }).click();
  await saw(page, /No data available/);
});

test('the summary counts every choice and averages the ratings', async ({ staff, api }) => {
  const id = await three(api);
  const page = await open(staff, id);
  await expect(rows(page)).toHaveCount(3);
  await page.getByRole('button', { name: /Analytics Summary/ }).click();
  await expect(page.getByText('★ 3.7')).toBeVisible();
  await expect(page.getByText('Average of 3 ratings')).toBeVisible();
  await expect(page.locator('.text-response-item').filter({ hasText: 'less salt' })).toBeVisible();
  const counts = await page.evaluate(() => Object.values(window.Chart.instances).map((c) => Object.fromEntries(c.data.labels.map((l, i) => [l, c.data.datasets[0].data[i]]))));
  expect(counts).toContainEqual({ Poha: 2, Upma: 1 });
  expect(counts).toContainEqual({ Sat: 1, Sun: 2 });
  await expect(page.locator('.analytics-card').filter({ hasText: 'Grid' })).toContainText('Come');
  await page.getByRole('button', { name: /Table View/ }).click();
  await expect(rows(page).first()).toBeVisible();
});

test('a form nobody has answered says so everywhere', async ({ staff, api }) => {
  const id = await make(api);
  const page = await open(staff, id);
  await expect(page.getByText('No responses received')).toBeVisible();
  await page.getByRole('button', { name: /Export to Excel/ }).click();
  await saw(page, /No data available/);
  await page.getByRole('button', { name: /Analytics Summary/ }).click();
  await expect(page.locator('#analyticsGrid')).toContainText(/No analytics available|No responses/);
});

test('one answer is removed after a yes, and not after a no', async ({ staff, api, db }) => {
  const id = await three(api);
  const page = await open(staff, id);
  const asha = rows(page).filter({ hasText: '1000000101' });
  page.answer = false;
  await asha.getByTitle('Delete response').click();
  await expect(asha).toBeVisible();
  await asha.getByTitle('Delete response').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('#metaCount')).toHaveText('2');
  expect(await db('SELECT cardno FROM custom_form_responses WHERE form_id = ? ORDER BY cardno', [id])).toEqual([{ cardno: '1000000108' }, { cardno: '1000000119' }]);
});

test('an answer removed while the table is filtered is not in the Excel file', async ({ staff, api }) => {
  test.fail(true, 'known: after deleting an answer with a filter on, the table forgets the filter and the Excel export still contains the deleted answer');
  const id = await three(api);
  const page = await open(staff, id);
  await page.locator('#searchQuery').fill('poha');
  await expect(rows(page)).toHaveCount(2);
  await rows(page).filter({ hasText: '1000000101' }).getByTitle('Delete response').click();
  await expect(page.locator('#metaCount')).toHaveText('2');
  expect((await exportAll(page)).rows.map((r) => String(r['Card No']))).not.toContain('1000000101');
});

test('a flat host form shows which flat owners still have to answer', async ({ staff, api }) => {
  const id = await make(api, { title: 'Flat host Paryushan', dept_name: 'room', fields: [{ id: 'flatno', type: 'text', label: 'Flat No' }] }, 'roomAdmin');
  await answer(api, id, '1000000107', { flatno: '101' });
  const page = await open(staff, id, 'roomAdmin');
  await expect(page.locator('#metaPendingFlats')).toHaveText('1 / 2');
  await page.getByRole('button', { name: /Pending Flat Owners/ }).click();
  const pending = page.locator('#pendingFlatsTable tbody tr');
  await expect(pending.first()).toContainText('102');
  await page.locator('#searchPendingFlats').fill('101');
  await expect(pending.filter({ hasText: '102' })).toHaveCount(0);
  await page.getByRole('button', { name: /Export Pending to Excel/ }).click();
  await saw(page, /No pending flat owners/);
  await page.locator('#searchPendingFlats').fill('102');
  const file = await excel(page, () => page.getByRole('button', { name: /Export Pending to Excel/ }).click());
  expect([file.name, file.sheet]).toEqual(['Flat_host_Paryushan_Pending_Flats.xlsx', 'Pending Flats']);
  expect(file.rows.map((r) => [String(r['Flat No']), r['Owner Name']]).every(([flat]) => flat === '102')).toBe(true);
  expect(file.rows.length).toBe(2);
});

test('another team cannot open the answers', async ({ staff, api }) => {
  const id = await three(api);
  expect((await api('GET', `/admin/forms/${id}/responses`, null, 'wifiAdmin')).status).toBe(403);
  const page = await open(staff, id, 'wifiAdmin');
  await expect(page.getByText(/do not have access/i).first()).toBeVisible();
  await expect(page.getByText('less salt')).toHaveCount(0);
});
