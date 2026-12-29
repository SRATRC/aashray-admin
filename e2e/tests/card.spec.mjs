// Card work: find, issue, edit, move a guest, reset a password, look at a person's history and their credits.
import { test, expect, saw } from '../test.mjs';

const CARDS = '/admin/card/index.html';

async function find(page, text) {
  await page.getByLabel('Search by name or mobno:').fill(text);
}
const row = (page, text) => page.locator('#data-list tbody tr', { hasText: text });
const messages = async (sent, template) => (await sent()).whatsapp.filter((m) => m.template === template);

async function fillNewCard(page, card) {
  const values = {
    'Card Number:': '2000000001', 'Card Issued To:': 'Meena Vakil', 'Date of Birth:': '1990-04-12', 'Phone No:': '5000000901',
    'E-mail address:': 'meena@example.invalid', 'ID No:': 'PQRSX9999Z', 'Address:': '7 Hill Road', 'PIN:': '400050', ...card
  };
  for (const [label, value] of Object.entries(values)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel('Country:').selectOption('India');
  await page.getByLabel('State:').selectOption('Maharashtra');
  await page.getByLabel('City:').selectOption('Mumbai');
  await page.getByLabel('Centre:').selectOption('Pune');
}

async function edit(page, name) {
  await find(page, name);
  await row(page, name).getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByLabel('City:')).not.toHaveValue('');
}

test('staff find a card by name, phone or number, and a name with HTML stays plain text', async ({ staff, world }) => {
  const page = await staff('cardAdmin', CARDS);
  const { tricky, asha, dev } = world.people;
  await find(page, "o'neil");
  await expect(row(page, tricky.name)).toContainText(tricky.cardno);
  await expect(page.locator('#data-list b')).toHaveCount(0);
  await find(page, asha.phone);
  await expect(row(page, asha.name)).toContainText(asha.cardno);
  await expect(page.locator('#data-list tbody tr')).toHaveCount(1);
  await find(page, dev.cardno);
  await expect(row(page, dev.name)).toContainText(dev.phone);
  await find(page, '%');
  await expect(page.locator('#data-list')).toBeHidden();
  await find(page, '');
  await expect(page.locator('#data-list')).toBeHidden();
});

test('a password reset asks first, then lets the member sign in with the starter password', async ({ staff, world, db, sent, api, stack }) => {
  const { asha } = world.people;
  await db("UPDATE card_db SET password = 'something-else' WHERE cardno = ?", [asha.cardno]);
  const hash = async () => (await db('SELECT password FROM card_db WHERE cardno = ?', [asha.cardno]))[0].password;
  const page = await staff('officeAdmin', CARDS);
  await find(page, asha.name);
  const reset = row(page, asha.name).getByRole('button', { name: 'Reset PWD' });

  page.answer = false;
  await reset.click();
  expect(page.dialogs.at(-1)).toContain(`reset password for ${asha.name}`);
  expect(await hash()).toBe('something-else');

  await stack.control('POST /network', { mode: 'down', match: '/card/reset-pwd' });
  await reset.click();
  await saw(page, /Failed to reset password/);
  expect(await hash()).toBe('something-else');
  await stack.control('POST /network', { mode: 'up' });

  await reset.click();
  await saw(page, `Password reset to 'vitraag' for ${asha.name}`);
  const login = await api('POST', '/client/verifyAndLogin', { mobno: asha.phone, password: 'vitraag' });
  expect(login.status).toBe(200);
  expect((await messages(sent, 'password_reset_admin')).map((m) => m.text)).toEqual([[asha.name]]);
});

test('office staff issue a new card once, even when Submit is pressed twice', async ({ staff, db, sent }) => {
  const page = await staff('cardAdmin', CARDS);
  await page.getByRole('button', { name: 'Add New Card' }).click();
  await fillNewCard(page);
  await page.getByRole('button', { name: 'Submit' }).dblclick();
  await saw(page, 'Card assigned successfully!');
  await page.waitForURL('**/card/index.html');
  expect(page.dialogs).toHaveLength(1);
  expect(await db('SELECT issuedto, mobno, status, res_status, center, city, gender, updatedBy FROM card_db WHERE cardno = ?', ['2000000001']))
    .toEqual([{ issuedto: 'Meena Vakil', mobno: 5000000901, status: 'offprem', res_status: 'MUMUKSHU', center: 'Pune', city: 'Mumbai', gender: 'M', updatedBy: 'cardAdmin' }]);
  expect((await messages(sent, 'card_account_created')).map((m) => m.text)).toEqual([['Meena Vakil', '2000000001']]);
});

test('a guest card needs a guest type and a real reference card', async ({ staff, world, db }) => {
  const page = await staff('cardAdmin', '/admin/card/createCard.html');
  await fillNewCard(page);
  await page.getByLabel('Residential Status:').selectOption('GUEST');
  const submit = page.getByRole('button', { name: 'Submit' });
  await page.getByLabel('Reference Card Number:').fill('9999999999');
  await submit.click();
  await saw(page, /enter both Reference Card Number and Guest Type/);
  await page.getByLabel('Guest Type:').selectOption('Driver');
  await submit.click();
  await saw(page, 'Reference card 9999999999 does not exist');
  expect(await db('SELECT cardno FROM card_db WHERE cardno = ?', ['2000000001'])).toEqual([]);

  await page.getByLabel('Reference Card Number:').fill(world.people.dev.cardno);
  await submit.click();
  await saw(page, 'Card assigned successfully!');
  expect(await db('SELECT cardno, type FROM guest_relationship WHERE guest = ?', ['2000000001']))
    .toEqual([{ cardno: world.people.dev.cardno, type: 'Driver' }]);
});

test('a card number already in use is refused and named', async ({ staff, world, db }) => {
  const page = await staff('cardAdmin', '/admin/card/createCard.html');
  await fillNewCard(page, { 'Card Number:': world.people.asha.cardno });
  await page.getByRole('button', { name: 'Submit' }).click();
  await saw(page, `Card number ${world.people.asha.cardno} already exists`);
  expect((await db('SELECT issuedto FROM card_db WHERE cardno = ?', [world.people.asha.cardno]))[0].issuedto).toBe(world.people.asha.name);
});

test('a phone number already in use is refused, and the message says it is the phone number', async ({ staff, world, db }) => {
  test.fail(true, 'known: a repeated phone number is refused with "Card number must be unique"');
  const page = await staff('cardAdmin', '/admin/card/createCard.html');
  await fillNewCard(page, { 'Phone No:': world.people.asha.phone });
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(await db('SELECT cardno FROM card_db WHERE cardno = ?', ['2000000001'])).toEqual([]);
  expect(page.dialogs[0]).toMatch(/phone|mobile/i);
});

test('staff correct a card: only what changed is reported to the member, at the new number', async ({ staff, world, db, sent }) => {
  const { asha } = world.people;
  const page = await staff('officeAdmin', CARDS);
  await edit(page, asha.name);
  await expect(page.getByLabel('Card Number:', { exact: true })).not.toBeEditable();
  await expect(page.getByLabel('Issued To:')).toHaveValue(asha.name);
  await expect(page.locator('#center')).toHaveValue('Mumbai');
  await page.getByLabel('Mobile Number:').fill('5000000902');
  await page.getByLabel('Country:').selectOption('India');
  await page.getByLabel('State:').selectOption('Gujarat');
  await page.getByLabel('City:').selectOption('Ahmedabad');
  await page.locator('#center').selectOption('Kolkata');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'Card updated successfully!');
  await page.waitForURL('**/card/index.html');
  expect(await db('SELECT issuedto, mobno, state, city, center, email, res_status, updatedBy FROM card_db WHERE cardno = ?', [asha.cardno]))
    .toEqual([{ issuedto: asha.name, mobno: 5000000902, state: 'Gujarat', city: 'Ahmedabad', center: 'Kolkata', email: 'asha@example.invalid', res_status: 'MUMUKSHU', updatedBy: 'officeAdmin' }]);
  const told = await messages(sent, 'profile_updated');
  expect(told).toHaveLength(1);
  expect(told[0].to).toContain('5000000902');
  expect(told[0].text[3]).toBe('Mobile Number, City, State, Center');
});

test('saving a card without changes sends no message, and another number in use is refused', async ({ staff, world, db, sent, allow }) => {
  allow({ server: /card\/update/ }); // the refusal comes back as a server error; the next test is about that
  const { asha, dev } = world.people;
  const page = await staff('cardAdmin', CARDS);
  await edit(page, asha.name);
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'Card updated successfully!');
  expect(await messages(sent, 'profile_updated')).toEqual([]);

  await page.waitForURL('**/card/index.html');
  await edit(page, asha.name);
  await page.getByLabel('Mobile Number:').fill(dev.phone);
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, /Error updating card/);
  expect((await db('SELECT mobno FROM card_db WHERE cardno = ?', [asha.cardno]))[0].mobno).toBe(Number(asha.phone));
});

test('changing to a phone number in use says which field is wrong', async ({ staff, world, allow }) => {
  test.fail(true, 'known: changing to a phone number already in use answers as a server error that does not name the phone');
  const page = await staff('cardAdmin', CARDS);
  await edit(page, world.people.asha.name);
  await page.getByLabel('Mobile Number:').fill(world.people.dev.phone);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  expect(page.dialogs[0]).toMatch(/phone|mobile/i);
});

test('staff move a guest to another host, and ending guest status asks first', async ({ staff, world, db }) => {
  const { tara, asha, dev } = world.people;
  const links = () => db('SELECT cardno, type FROM guest_relationship WHERE guest = ?', [tara.cardno]);
  const page = await staff('cardAdmin', CARDS);
  await edit(page, tara.name);
  await expect(page.getByLabel('Reference Card Number:')).toHaveValue(asha.cardno);
  await expect(page.getByText(`Current reference card: ${asha.name} (${asha.cardno})`)).toBeVisible();
  await expect(page.getByLabel('Guest Type:')).toHaveValue('friend');

  await page.getByLabel('Reference Card Number:').fill('9999999999');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'Reference card 9999999999 does not exist');
  await page.getByLabel('Reference Card Number:').fill(tara.cardno);
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'A guest cannot be their own reference card');
  expect(await links()).toEqual([{ cardno: asha.cardno, type: 'friend' }]);

  await page.getByLabel('Reference Card Number:').fill(dev.cardno);
  await page.getByLabel('Guest Type:').selectOption('family');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, 'Card updated successfully!');
  expect(await links()).toEqual([{ cardno: dev.cardno, type: 'family' }]);

  await page.waitForURL('**/card/index.html');
  await edit(page, tara.name);
  await page.getByLabel('Residential Status:').selectOption('MUMUKSHU');
  await expect(page.getByLabel('Reference Card Number:')).toBeHidden();
  page.answer = false;
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, `stop being a guest of ${dev.name}`);
  expect(await links()).toEqual([{ cardno: dev.cardno, type: 'family' }]);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(links).toEqual([]);
  expect((await db('SELECT res_status FROM card_db WHERE cardno = ?', [tara.cardno]))[0].res_status).toBe('MUMUKSHU');
});

test('a member cannot be made a guest without a host, and the edit page needs a chosen card', async ({ staff, world, db }) => {
  const { dev } = world.people;
  const page = await staff('cardAdmin', CARDS);
  await edit(page, dev.name);
  await page.getByLabel('Residential Status:').selectOption('GUEST');
  await expect(page.getByLabel('Guest Type:')).toBeDisabled();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByLabel('Reference Card Number:')).toHaveJSProperty('validity.valueMissing', true);
  expect(page.dialogs).toEqual([]);
  expect((await db('SELECT res_status FROM card_db WHERE cardno = ?', [dev.cardno]))[0].res_status).toBe('MUMUKSHU');

  const fresh = await staff('cardAdmin', '/admin/card/updateCard.html');
  await saw(fresh, 'No card number found in session');
});

test('the history of a person shows their stays, meals, open requests and WiFi', async ({ staff, world, db }) => {
  const { vikram } = world.people;
  await db('INSERT INTO permanent_wifi_codes (cardno, username, code, ssid, status, requested_at, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NOW(), NOW(), NOW())',
    [vikram.cardno, '<b>phone</b>', 'SECRET-77', 'Aashray', 'approved']);
  const page = await staff('officeAdmin', CARDS);
  await find(page, vikram.name);
  await row(page, vikram.name).getByRole('button', { name: 'View History' }).click();
  await expect(page.locator('#personName')).toHaveText(`${vikram.name} (${vikram.cardno}, MUMUKSHU)`);
  const past = page.locator('#past');
  await expect(past.getByRole('row', { name: /Room/ }).first()).toContainText('checkedin');
  await expect(past.getByRole('row', { name: /Flat/ })).toContainText('checkedout');
  await expect(past.getByRole('row', { name: /Food/ })).toHaveCount(2);
  await expect(past.getByRole('row', { name: /Gate/ })).toHaveCount(1);
  await expect(page.locator('#upcoming')).toHaveText('No records found');
  await expect(page.locator('#maintenance')).toContainText('Fan is not working');
  await expect(page.locator('#maintenance')).not.toContainText('Tap is leaking');
  await expect(page.locator('#wifi')).toContainText('<b>phone</b>');
  await expect(page.locator('#wifi')).not.toContainText('SECRET-77');
  await expect(page.locator('#summaryBox')).toContainText('Total Upcoming: 0');
  await expect(page.locator('#summaryBox')).toContainText('Open Maintenance: 2');
});

test('history with upcoming bookings, a failed load, and a page opened with no card', async ({ staff, world, stack }) => {
  const { hetal, asha } = world.people;
  const page = await staff('cardAdmin', '/admin/card/personHistory.html');
  await saw(page, 'Card not found');
  await page.waitForURL('**/card/index.html');
  await find(page, hetal.name);
  await row(page, hetal.name).getByRole('button', { name: 'View History' }).click();
  await expect(page.locator('#upcoming').getByRole('row', { name: /Adhyayan/ })).toContainText('confirmed');
  await expect(page.locator('#upcoming').getByRole('row', { name: /Utsav/ })).toBeVisible();
  await expect(page.locator('#past').getByRole('row', { name: /Travel/ })).toHaveCount(0);
  await expect(page.locator('#maintenance')).toContainText('No open maintenance requests');

  await page.goBack();
  await find(page, asha.name);
  await stack.control('POST /network', { mode: 'down', match: 'person-activity' });
  await row(page, asha.name).getByRole('button', { name: 'View History' }).click();
  await saw(page, /Failed to load history/);
  await expect(page.locator('#personName')).toHaveText(`Card ${asha.cardno}`);
});

test('the credit report behind card management lists balances, opens a ledger', async ({ staff, world, db }) => {
  const { pooja } = world.people;
  await db(`INSERT INTO transactions (id, cardno, bookingid, category, amount, discount, description, status, updatedBy, createdAt, updatedAt)
    VALUES (990001, ?, 'credit-lunch', 'lunch', 0, 120, 'credits used: 120', 'completed', 'x', '2020-01-02', '2020-01-02')`, [pooja.cardno]);
  const page = await staff('admin', CARDS);
  await page.getByRole('button', { name: 'Mumukshu Credit Report' }).click();
  const line = page.locator('#creditsTable tbody tr', { hasText: pooja.cardno });
  await expect(line.locator('td')).toHaveText(['1', pooja.cardno, pooja.name, '5000', '600', '900', '1500', '1 Test Lane', 'pooja@example.invalid', pooja.phone]);
  await line.locator('[data-category="food"]').click();
  await expect(page.getByText('FOOD Credit Transactions')).toBeVisible();
  await expect(page.getByRole('row', { name: /^credit-lunch/ })).toContainText('-120');
  await line.locator('[data-category="travel"]').click();
  await expect(page.getByText('No credit/debit transactions found.')).toBeVisible();
});

test('only card staff can issue, change or reset a card', async ({ api, world, db, watched }) => { // asking for watched gives this page-less test a fresh backend
  const { asha } = world.people;
  const attempts = [
    ['POST', '/admin/card/create', { cardno: '2000000009', issuedto: 'X', gender: 'M', mobno: '5000000999', res_status: 'MUMUKSHU' }],
    ['PUT', '/admin/card/update', { cardno: asha.cardno, issuedto: 'Changed' }],
    ['PUT', '/admin/card/transfer', { cardno: asha.cardno, new_cardno: '2000000009' }],
    ['POST', '/admin/card/reset-pwd', { cardno: asha.cardno }]
  ];
  for (const role of ['roomAdmin', 'accountsAdmin', 'gateAdmin', 'utsavAdminReadOnly']) {
    for (const [method, path, body] of attempts) expect((await api(method, path, body, role)).status, `${role} ${path}`).toBe(401);
  }
  for (const [method, path, body] of attempts) expect((await api(method, path, body)).status, `no sign-in ${path}`).toBe(401);
  expect((await api('GET', `/admin/card/by-mobile/${asha.phone}`, null, 'roomAdmin')).body.data.cardno).toBe(asha.cardno);
  expect((await api('GET', `/admin/card/person-activity?cardno=${asha.cardno}`, null, 'foodAdmin')).status).toBe(401);
  expect(await db('SELECT cardno, issuedto FROM card_db WHERE cardno IN (?, ?)', [asha.cardno, '2000000009'])).toEqual([{ cardno: asha.cardno, issuedto: asha.name }]);
});

test('an expired sign-in saves nothing', async ({ staff, world, db }) => {
  const { asha } = world.people;
  const page = await staff('cardAdmin', CARDS);
  await edit(page, asha.name);
  await page.evaluate(() => sessionStorage.setItem('token', 'a.b.c'));
  await page.getByLabel('Issued To:').fill('Someone Else');
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, /Error updating card/);
  expect((await db('SELECT issuedto FROM card_db WHERE cardno = ?', [asha.cardno]))[0].issuedto).toBe(asha.name);
});
