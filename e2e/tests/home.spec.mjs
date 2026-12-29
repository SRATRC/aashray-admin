// The home page: which cards each job gets, and that every card opens for that job.
import { test, expect } from '../test.mjs';

const ACCOUNT = 'account/index.html', SL = 'common/shortLinks.html', FB = 'forms/index.html', WA = 'whatsapp/index.html';
const ADH = 'adhyayan/index.html', CARD = 'card/index.html', ROOM = 'room/index.html';
const report = (at) => `adhyayan/adhyayanReport.html?location=${at}`;
const upkeep = (of) => `maintenance/maintenance.html?department=${of}`;

const CARDS = {
  accountsAdmin: [ACCOUNT, SL, FB],
  roomAdmin: [ROOM, SL, FB],
  cardAdmin: [CARD, SL, FB],
  officeAdmin: [ADH, CARD, ROOM, WA, SL, FB],
  foodAdmin: ['food/index.html', SL, FB],
  gateAdmin: ['gate/index.html'],
  adhyayanAdmin: [ADH, WA, SL, FB],
  adhyayanAdminKol: [report('Kolkata')],
  adhyayanAdminRaj: [report('Rajnandgaon')],
  adhyayanAdminDhu: [report('Dhule')],
  utsavAdminRaj: ['utsav/utsavReport.html?location=Rajnandgaon'],
  travelAdmin: ['travel/index.html', SL, FB],
  travelAdminDri: ['travel/fetchBookingsForDriver.html'],
  maintenanceAdmin: [upkeep('maintenance')],
  electricalAdmin: [upkeep('electrical')],
  housekeepingAdmin: [upkeep('housekeeping'), 'housekeeping/index.html', 'room/occupancyReport.html'],
  adhyayanAdminReadOnly: [ADH, WA],
  utsavAdmin: ['utsav/index.html', WA, SL, FB],
  avtAdmin: ['avt/index.html', SL, FB],
  utsavAdminReadOnly: ['utsav/utsavCentre.html', WA],
  wifiAdmin: ['wifi/index.html', SL, FB],
  smilesAdmin: ['food/manageBulkFood.html'],
  foodPlateAdmin: ['food/plateCount.html'],
  satshrutAdmin: ['satshrut/index.html']
};

const hrefs = async (page) => {
  await expect(page.locator('#adminMenuGrid a').first()).toBeVisible();
  return page.locator('#adminMenuGrid a').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
};

for (const [role, cards] of Object.entries(CARDS)) {
  test(`${role} gets their own cards and each one opens`, async ({ staff, stack }) => {
    const page = await staff(role);
    const shown = await hrefs(page);
    expect(shown.map((h) => h.split('%20')[0].toLowerCase()).sort()).toEqual(cards.map((h) => h.toLowerCase()).sort());
    for (const href of shown.filter((h) => h !== SL && h !== FB)) {
      await page.goto(new URL(href, `${stack.panel}/admin/`).href);
      await expect(page).toHaveURL(new RegExp(href.split('?')[0].replace(/\./g, '\\.')));
    }
    expect(page.dialogs.filter((m) => /not authorized|No valid/i.test(m))).toEqual([]);
  });
}

test('the super admin gets every area', async ({ staff }) => {
  const page = await staff('admin');
  await expect(page.locator('#adminMenuGrid a').first()).toBeVisible();
  for (const name of ['Account Management', 'Admin Management', 'Temporary Access Links', 'Short Link Management', 'Form Builder', 'WhatsApp Automation', 'Satshrut', 'Food Management', 'Room Management']) {
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  }
});

test('someone with two jobs sees shared cards once', async ({ staff, db }) => {
  const [{ id }] = await db("SELECT id FROM admin_users WHERE username = 'roomAdmin'");
  await db("INSERT INTO admin_roles (user_id, role_name, status, createdAt, updatedAt, updatedBy) VALUES (?, 'cardAdmin', 'active', NOW(), NOW(), 'test')", [id]);
  const roles = { roles: '["roomAdmin","cardAdmin"]' };
  const page = await staff('roomAdmin', '/admin/adminhome.html', roles);
  expect((await hrefs(page)).sort()).toEqual([CARD, SL, FB, ROOM].sort());
});
