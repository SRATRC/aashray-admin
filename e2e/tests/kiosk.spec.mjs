// The self-service kiosk: a member scans a card and checks in or out without staff.
import { test, expect } from '../test.mjs';

const KIOSK = '/admin/room/selfKiosk.html';
const CHECKIN = '/admin/room/selfCheckin.html';
const CHECKOUT = '/admin/room/selfCheckout.html';

// The browser's own QR reader never answers in a headless browser, so the page uses the library it ships with.
const readWithLibrary = (context) => context.addInitScript(() => { delete window.BarcodeDetector; });

// Puts the number in the box without key events, then presses the button. fill() would look like a scanner
// and submit by itself; the scanner and slow typing have their own test.
const enter = async (page, cardno) => {
  await page.getByRole('textbox', { name: /Card No/ }).evaluate((box, value) => (box.value = value), cardno);
  await page.locator('#submitManualBtn').click();
};
// With the page's clock in the test's hands a button never counts as still, so type and press Enter.
const type = async (page, cardno) => {
  await page.getByRole('textbox', { name: /Card No/ }).fill(cardno);
  await page.getByRole('textbox', { name: /Card No/ }).press('Enter');
};
const press = (page, name) => page.getByRole('button', { name, exact: true }).click();
const result = (page) => page.locator('#resultOverlay');

async function stay(db, { id, table = 'room_booking', cardno, from, to, status, place, bookedBy = null, roomtype = 'nac' }) {
  const unit = table === 'room_booking' ? 'roomno, roomtype, gender' : 'flatno';
  const values = table === 'room_booking' ? [place, roomtype, 'M'] : [place];
  await db(
    `INSERT INTO ${table} (bookingid, cardno, bookedBy, checkin, checkout, nights, status, ${unit}, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, DATE_ADD(?, INTERVAL ? DAY), DATE_ADD(?, INTERVAL ? DAY), ?, ?, ${values.map(() => '?')}, 'USER', NOW() - INTERVAL 1 DAY, NOW() - INTERVAL 1 DAY)`,
    [id, cardno, bookedBy, ...[from, to].flatMap((d) => [new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10), d]), to - from, status, ...values]
  );
}
const statusOf = async (db, id, table = 'room_booking') => (await db(`SELECT status FROM ${table} WHERE bookingid = ?`, [id]))[0].status;
const roomCredit = async (db, cardno) => {
  const [{ credits }] = await db('SELECT credits FROM card_db WHERE cardno = ?', [cardno]);
  return (typeof credits === 'string' ? JSON.parse(credits) : credits)?.room || 0;
};

test('an arriving member scans a QR code, checks in once, and gets a room and a WiFi code', async ({ staff, world, db, sent, camera, context }) => {
  await readWithLibrary(context);
  const page = await staff('kioskAdmin', KIOSK);
  await expect(page.locator('#reader video')).toBeVisible();
  await camera(page, `cardnumber=${world.people.hetal.cardno}`);

  await expect(page.getByText('Check in?')).toBeVisible();
  await expect(page.getByText('19A'), 'the room stays hidden until check-in').toBeHidden();
  await camera(page, null);
  await page.getByRole('button', { name: 'Confirm Check-In' }).dblclick();

  await expect(result(page)).toContainText('Check-In Successful!');
  await expect(page.locator('#resultRoomNo')).toHaveText('19A');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('checkedin');
  const codes = await db('SELECT password FROM wifi_pwd WHERE cardno = ?', [world.people.hetal.cardno]);
  expect(codes).toHaveLength(1);
  await expect(page.locator('#resultWifiCode')).toHaveText(codes[0].password);
  await expect.poll(async () => (await sent()).whatsapp.length).toBeGreaterThan(0);

  // Scanning again straight away must not check them out: it shows the stay, with the same WiFi code.
  await press(page, 'Done / Next Guest');
  await enter(page, world.people.hetal.cardno);
  await expect(page.getByText('Already checked in. Is this you?')).toBeVisible();
  await press(page, 'View Stay Details');
  await expect(page.locator('#infoWifiCode')).toHaveText(codes[0].password);
  await expect(page.locator('#infoRoomNo')).toHaveText('19A');

  // Leaving on the arrival day gives the whole ₹2100 back as room credit.
  await press(page, 'Request Early Check-Out');
  await expect(page.getByText('Confirm Early Check-Out?')).toBeVisible();
  await expect(page.locator('#confirmNote')).toContainText('₹2100 will be added to your credits');
  await press(page, 'Confirm Early Check-Out (Credit: ₹2100)');
  await expect(result(page)).toContainText('Check-Out Successful!');
  expect(await roomCredit(db, world.people.hetal.cardno)).toBe(2100);
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('admin cancelled');
  expect(await db("SELECT nights, status FROM room_booking WHERE cardno = ? AND status = 'checkedout'", [world.people.hetal.cardno]))
    .toEqual([{ nights: 0, status: 'checkedout' }]);
  expect((await db('SELECT COUNT(*) AS n FROM wifi_pwd WHERE cardno = ?', [world.people.hetal.cardno]))[0].n).toBe(1);
});

for (const [at, fee, button] of [
  ['10:30', 0, 'Confirm Check-Out'],
  ['13:00', 350, 'Acknowledge Fee (₹350) & Check-Out'],
  ['16:00', 700, 'Acknowledge Fee (₹700) & Check-Out']
]) {
  test(`checking out at ${at} on the last day charges ₹${fee}`, async ({ staff, stack, world, db }) => {
    await stack.control('POST /clock', { at });
    const page = await staff('roomAdmin', KIOSK);
    await enter(page, world.people.vikram.cardno);
    await expect(page.getByText('Check out?')).toBeVisible();
    if (fee) await expect(page.locator('#confirmNote')).toContainText(`Late check-out fee: ₹${fee}`);
    else await expect(page.locator('#confirmNote')).toBeHidden();
    await press(page, button);

    await expect(result(page)).toContainText('Check-Out Successful!');
    expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedout');
    expect(await db("SELECT amount, status FROM transactions WHERE amt_type = 'late_checkout_room'", []))
      .toEqual(fee ? [{ amount: fee, status: 'cash pending' }] : []);
  });
}

test('the kiosk turns people away with the reason, and changes nothing', async ({ staff, world, db }) => {
  const page = await staff('officeAdmin', KIOSK);
  const refused = async (cardno, title, text) => {
    await enter(page, cardno);
    await expect(result(page)).toContainText(title);
    await expect(result(page)).toContainText(text);
    await page.getByRole('button', { name: 'Dismiss / Scan Next' }).click();
  };
  await refused('9999999999', 'Card Not Found', '9999999999 was not found');
  await refused(world.people.asha.cardno, 'No Active Reservation', 'Asha Mehta');
  await refused(world.people.bhavin.cardno, 'Payment Incomplete', 'room reservation is pending payment');

  // Booked for today by someone else, not paid: the kiosk names who has to pay.
  await stay(db, { id: 'k-tara', cardno: world.people.tara.cardno, bookedBy: world.people.asha.cardno, from: 0, to: 2, status: 'pending', place: '20B' });
  await refused(world.people.tara.cardno, 'Payment Incomplete', 'booked by Asha Mehta');

  // A future booking: not today. The name with HTML in it shows as typed.
  await stay(db, { id: 'k-tricky', cardno: world.people.tricky.cardno, from: 4, to: 6, status: 'pending checkin', place: '21B' });
  await refused(world.people.tricky.cardno, 'No Check-In for Today', world.people.tricky.name);

  // Flats: the owner is told to pay, a guest is told the owner pays.
  await stay(db, { id: 'k-flat-own', table: 'flat_booking', cardno: world.people.nitin.cardno, from: 0, to: 2, status: 'pending', place: 101 });
  await refused(world.people.nitin.cardno, 'Payment Incomplete', 'Payment for Flat 101 is pending');
  await stay(db, { id: 'k-flat-guest', table: 'flat_booking', cardno: world.people.dev.cardno, from: 0, to: 2, status: 'pending', place: 101 });
  await refused(world.people.dev.cardno, 'Payment Incomplete', 'Flat Owner: Nitin Parekh');
  await stay(db, { id: 'k-flat-later', table: 'flat_booking', cardno: world.people.kishor.cardno, from: 5, to: 7, status: 'pending', place: 101 });
  await refused(world.people.kishor.cardno, 'Payment Incomplete', 'must be settled by the flat owner');
  expect(await db("SELECT COUNT(*) AS n FROM room_booking WHERE status = 'checkedin'")).toEqual([{ n: 1 }]);
});

test('on room change day one press leaves the old room and checks in to the new one', async ({ staff, stack, world, db }) => {
  await stack.control('POST /clock', { at: '10:00' });
  await stay(db, { id: 'k-next', cardno: world.people.vikram.cardno, from: 0, to: 2, status: 'pending checkin', place: '22B' });
  const page = await staff('roomAdmin', KIOSK);
  await enter(page, world.people.vikram.cardno);
  await press(page, 'Continue');
  await press(page, 'Check Out of Room 21A & Check In to Room 22B');

  await expect(result(page)).toContainText('Room Switch Successful!');
  await expect(result(page)).toContainText('Checked out of 21A and checked in to 22B');
  await expect(page.locator('#resultRoomNo')).toHaveText('22B');
  expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedout');
  expect(await statusOf(db, 'k-next')).toBe('checkedin');
});

test('on room change day the member can also only check out, or cancel', async ({ staff, stack, world, db }) => {
  await stack.control('POST /clock', { at: '16:00' });
  await stay(db, { id: 'k-next', cardno: world.people.vikram.cardno, from: 0, to: 2, status: 'pending checkin', place: '22B' });
  const page = await staff('roomAdmin', KIOSK);
  await enter(page, world.people.vikram.cardno);
  await press(page, 'Continue');
  await expect(page.getByRole('button', { name: 'Switch to Room 22B (Late Fee: ₹700)' })).toBeVisible();
  await page.locator('#choiceCancelBtn').click();
  await expect(page.locator('#choiceOverlay')).toBeHidden();
  expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedin');

  await enter(page, world.people.vikram.cardno);
  await press(page, 'Continue');
  await press(page, 'Check Out of Room 21A Only');
  await press(page, 'Acknowledge Fee (₹700) & Check-Out');
  await expect(result(page)).toContainText('Check-Out Successful!');
  expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedout');
  expect(await statusOf(db, 'k-next')).toBe('pending checkin');
});

test('someone staying on who has a new booking today chooses to keep or leave the old one', async ({ staff, world, db }) => {
  const { vikram, chirag } = world.people;
  await db('UPDATE room_booking SET checkout = DATE_ADD(checkin, INTERVAL 5 DAY), nights = 5 WHERE bookingid = ?', [world.bookings.vikramStay]);
  await db("UPDATE card_db SET status = 'onprem' WHERE cardno = ?", [chirag.cardno]);
  await stay(db, { id: 'k-flat', table: 'flat_booking', cardno: vikram.cardno, from: 0, to: 2, status: 'pending checkin', place: 101 });
  await stay(db, { id: 'k-old', cardno: chirag.cardno, from: -1, to: 4, status: 'checkedin', place: '50A' });
  await stay(db, { id: 'k-new', table: 'flat_booking', cardno: chirag.cardno, from: 0, to: 2, status: 'pending checkin', place: 102 });
  const page = await staff('roomAdmin', KIOSK);

  await enter(page, vikram.cardno);
  await press(page, 'Continue');
  await press(page, 'Check In to Flat 101 (Keep Room 21A)');
  await expect(result(page)).toContainText('Check-In Successful!');
  await expect(page.locator('#resultRoomNo')).toHaveText('101');
  expect([await statusOf(db, world.bookings.vikramStay), await statusOf(db, 'k-flat', 'flat_booking')]).toEqual(['checkedin', 'checkedin']);

  await press(page, 'Done / Next Guest');
  await enter(page, chirag.cardno);
  await press(page, 'Continue');
  await press(page, 'Check Out of Room 50A Early & Check In to Flat 102');
  await expect(result(page)).toContainText('Checked out early from 50A and checked in to 102');
  expect(await statusOf(db, 'k-new', 'flat_booking')).toBe('checkedin');
  expect(await db("SELECT COUNT(*) AS n FROM room_booking WHERE cardno = ? AND status = 'checkedin'", [chirag.cardno])).toEqual([{ n: 0 }]);
});

test('a member in the middle of a stay sees it, and is not checked out by scanning', async ({ staff, world, db }) => {
  await db('UPDATE room_booking SET checkout = DATE_ADD(checkin, INTERVAL 5 DAY), nights = 5 WHERE bookingid = ?', [world.bookings.vikramStay]);
  const page = await staff('roomAdmin', KIOSK);
  await enter(page, world.people.vikram.cardno);
  await expect(page.getByText('Current stay active. Is this you?')).toBeVisible();
  await press(page, 'View Stay Details');
  await expect(page.locator('#infoMessage')).toContainText('checked in until');
  await expect(page.locator('#infoRoomNo')).toHaveText('21A');
  await press(page, 'Done');
  await expect(page.locator('#infoOverlay')).toBeHidden();
  expect(await statusOf(db, world.bookings.vikramStay)).toBe('checkedin');

  // Leaving early takes a second, separate choice.
  await enter(page, world.people.vikram.cardno);
  await press(page, 'View Stay Details');
  await press(page, 'Request Early Check-Out');
  await expect(page.getByText('Confirm Early Check-Out?')).toBeVisible();
  await page.getByRole('button', { name: /^Confirm Early Check-Out/ }).click();
  await expect(result(page)).toContainText('Check-Out Successful!');
  expect(await statusOf(db, world.bookings.vikramStay)).not.toBe('checkedin');
});

test('a flat guest checks in and out with no WiFi code', async ({ staff, world, db }) => {
  const { dev } = world.people;
  await stay(db, { id: 'k-flat', table: 'flat_booking', cardno: dev.cardno, bookedBy: world.people.nitin.cardno, from: 0, to: 2, status: 'pending checkin', place: 101 });
  const page = await staff('roomAdmin', KIOSK);
  await enter(page, dev.cardno);
  await expect(page.locator('#confirmBookerName')).toHaveText('Nitin Parekh');
  await press(page, 'Confirm Check-In');
  await expect(result(page)).toContainText('Check-In Successful!');
  await expect(page.locator('#resultRoomNo')).toHaveText('101');
  await expect(page.locator('#resultWifiCode')).toBeHidden();
  expect(await statusOf(db, 'k-flat', 'flat_booking')).toBe('checkedin');

  await db("UPDATE flat_booking SET checkout = checkin, nights = 0 WHERE bookingid = 'k-flat'");
  await press(page, 'Done / Next Guest');
  await enter(page, dev.cardno);
  await press(page, 'View Stay Details');
  await press(page, 'Check Out');
  await press(page, 'Confirm Check-Out');
  await expect(result(page)).toContainText('Check-Out Successful!');
  expect(await statusOf(db, 'k-flat', 'flat_booking')).toBe('checkedout');
});

test('cancelling, or walking away, changes nothing and frees the scanner', async ({ staff, world, db }) => {
  const page = await staff('roomAdmin', null);
  await page.clock.install();
  await page.goto(process.env.E2E_PANEL_URL + KIOSK);
  await type(page, world.people.hetal.cardno);
  await press(page, 'Cancel');
  await expect(page.getByText('Check in?')).toBeHidden();

  await page.clock.runFor(3000);
  await type(page, world.people.hetal.cardno);
  await expect(page.getByText('Check in?')).toBeVisible();
  await page.clock.runFor(21_000);
  await expect(page.getByText('Check in?')).toBeHidden();
  await expect(page.getByRole('textbox', { name: /Card No/ })).toHaveValue('');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('pending checkin');
  await page.clock.runFor(3000);

  // A result clears itself for the next person.
  await type(page, world.people.asha.cardno);
  await expect(result(page)).toContainText('No Active Reservation');
  await page.clock.runFor(11_000);
  await expect(result(page)).toBeHidden();
});

test('a USB scanner types the card and it is read by itself', async ({ staff, world }) => {
  const page = await staff('roomAdmin', KIOSK);
  const box = page.getByRole('textbox', { name: /Card No/ });
  await expect(box).toBeFocused();
  await box.pressSequentially(world.people.hetal.cardno, { delay: 5 });
  await expect(page.getByText('Check in?')).toBeVisible();
  await press(page, 'Cancel');

  // With the box not selected, a fast burst ending in Enter still counts.
  await box.blur();
  await page.keyboard.type(world.people.asha.cardno, { delay: 5 });
  await page.keyboard.press('Enter');
  await expect(result(page)).toContainText('Asha Mehta');
  await press(page, 'Dismiss / Scan Next');

  // A scanner that sends the whole text at once, with no Enter.
  await box.fill(JSON.stringify({ cardno: world.people.bhavin.cardno }));
  await expect(result(page)).toContainText('Payment Incomplete');
  await press(page, 'Dismiss / Scan Next');

  // A person typing: nothing happens until they press Submit.
  await box.pressSequentially('999999', { delay: 130 });
  await expect(result(page)).toBeHidden();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(result(page)).toContainText('999999 was not found');
});

test('when the server cannot be reached the kiosk says so and the member can try again', async ({ staff, stack, world, db }) => {
  const page = await staff('roomAdmin', KIOSK);
  await stack.control('POST /network', { mode: 'down', match: '/stay/kiosk/bookings' });
  await enter(page, world.people.hetal.cardno);
  await expect(result(page)).toContainText('Unable to connect to server');
  await press(page, 'Dismiss / Scan Next');

  // Only the check-in call fails: nothing may claim success.
  await stack.control('POST /network', { mode: 'down', match: '/stay/checkin/' });
  await enter(page, world.people.hetal.cardno);
  await press(page, 'Confirm Check-In');
  await expect(result(page)).toContainText('Unable to connect to server');
  await press(page, 'Dismiss / Scan Next');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('pending checkin');

  // The WiFi code cannot be made: the member is still checked in, and told to ask.
  await stack.control('POST /network', { mode: 'down', match: '/kiosk/wifi' });
  await enter(page, world.people.hetal.cardno);
  await press(page, 'Confirm Check-In');
  await expect(result(page)).toContainText('Check-In Successful!');
  await expect(result(page)).toContainText('A Wi-Fi code could not be issued');
});

test('an expired kiosk login says so and goes back to the sign-in page', async ({ staff, world, db }) => {
  const expired = `x.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.x`;
  const page = await staff('roomAdmin', null, { token: expired });
  await page.clock.install();
  await page.goto(process.env.E2E_PANEL_URL + KIOSK);
  await expect(page.getByText('Kiosk Session Expired')).toBeVisible();
  await enter(page, world.people.hetal.cardno);
  await expect(result(page)).toContainText('Session Expired');
  await page.clock.runFor(12_000);
  await page.waitForURL('**/admin/index.html');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('pending checkin');
});

test('a login the server rejects also ends the kiosk session', async ({ staff, world }) => {
  const page = await staff('foodAdmin', null, { roles: '["kioskAdmin"]' });
  await page.goto(process.env.E2E_PANEL_URL + KIOSK);
  await enter(page, world.people.hetal.cardno);
  await expect(result(page)).toContainText('Session Expired');
});

test('a tablet with no camera still works, and one with two can switch', async ({ staff, context, world }) => {
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => Promise.reject(new DOMException('no', 'NotAllowedError'));
    navigator.mediaDevices.enumerateDevices = async () => [];
  });
  const page = await staff('roomAdmin', KIOSK);
  await expect(page.getByText('Scanner Ready')).toBeVisible();
  await enter(page, world.people.asha.cardno);
  await expect(result(page)).toContainText('No Active Reservation');
});

test('the camera switch button and the full screen button work', async ({ staff, context, camera }) => {
  await readWithLibrary(context);
  await context.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia;
    window.__asked = [];
    navigator.mediaDevices.getUserMedia = (wanted) => (window.__asked.push(wanted.video?.deviceId?.exact), open(wanted));
    navigator.mediaDevices.enumerateDevices = async () =>
      ['Front camera', 'Back camera'].map((label) => ({ kind: 'videoinput', deviceId: label, groupId: label, label }));
  });
  const page = await staff('roomAdmin', KIOSK);
  const asked = () => page.evaluate(() => window.__asked.filter(Boolean));
  // The scan frame is drawn once the camera has really started, a moment after the picture appears.
  await expect(page.locator('#reader #qr-shaded-region')).toBeVisible();
  expect(await asked()).toEqual(['Back camera']);
  await page.getByRole('button', { name: 'Switch Camera' }).click();
  await expect.poll(asked).toEqual(['Back camera', 'Front camera']);
  await expect(page.locator('#reader video')).toHaveCount(1);
  await expect(page.locator('#reader video')).toBeVisible();

  await page.getByRole('button', { name: 'Toggle Fullscreen' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.keyboard.press('Control+Shift+F');
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
});

test('the check-in only kiosk checks in, shows the code again, and explains a refusal', async ({ staff, world, db }) => {
  const { hetal, asha, bhavin, sonal } = world.people;
  const page = await staff('kioskAdmin', CHECKIN);
  await enter(page, hetal.cardno);
  await press(page, 'Cancel');
  await enter(page, hetal.cardno);
  await press(page, 'Confirm Check-In');
  await expect(result(page)).toContainText('Check-In Successful!');
  await expect(page.locator('#resultRoomNo')).toHaveText('19A');
  const [{ password }] = await db('SELECT password FROM wifi_pwd WHERE cardno = ?', [hetal.cardno]);
  await expect(page.locator('#resultWifiCode')).toHaveText(password);
  await press(page, 'Done / Next Guest');

  await enter(page, hetal.cardno);
  await press(page, 'Yes, show my room & WiFi code');
  await expect(result(page)).toContainText('You are checked into Room 19A');
  await expect(page.locator('#resultWifiCode')).toHaveText(password);
  await press(page, 'Done / Next Guest');

  await enter(page, asha.cardno);
  await expect(result(page)).toContainText('No pending check-in found for Asha Mehta');
  await press(page, 'Dismiss / Scan Next');

  await stay(db, { id: 'k-unpaid', cardno: bhavin.cardno, from: 0, to: 2, status: 'pending', place: '22B' });
  await enter(page, bhavin.cardno);
  await expect(result(page)).toContainText('payment is not complete');
  await press(page, 'Dismiss / Scan Next');
  await enter(page, '123');
  await expect(result(page)).toContainText('Card Not Found');
  await press(page, 'Dismiss / Scan Next');

  // A flat guest sees the flat, without a WiFi code.
  await stay(db, { id: 'k-flat', table: 'flat_booking', cardno: sonal.cardno, from: 0, to: 2, status: 'checkedin', place: 101 });
  await enter(page, sonal.cardno);
  await press(page, 'Yes, show my flat details');
  await expect(result(page)).toContainText('You are checked into Flat 101');
});

test('the check-in only kiosk will not check in a stay that is not paid for', async ({ staff, stack, world, db }) => {
  await db("UPDATE transactions SET status = 'cash pending' WHERE bookingid = ?", [world.bookings.hetalStay]);
  await stay(db, { id: 'k-flat', table: 'flat_booking', cardno: world.people.dev.cardno, from: 0, to: 2, status: 'pending checkin', place: 101 });
  const page = await staff('roomAdmin', CHECKIN);
  await enter(page, world.people.hetal.cardno);
  await press(page, 'Confirm Check-In');
  await expect(result(page)).toContainText('Cannot check-in until payment is completed');
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('pending checkin');
  await press(page, 'Dismiss / Scan Next');
  await enter(page, world.people.dev.cardno);
  await press(page, 'Confirm Check-In');
  await expect(result(page)).toContainText('Check-In Successful!');
  expect(await statusOf(db, 'k-flat', 'flat_booking')).toBe('checkedin');

  await stack.control('POST /network', { mode: 'down', match: '/stay/kiosk/bookings' });
  await press(page, 'Done / Next Guest');
  await enter(page, world.people.dev.cardno);
  await expect(result(page)).toContainText('Unable to connect to server');
});

test('the check-out only kiosk tells a guest where the money goes, then checks them out', async ({ staff, world, db }) => {
  const { asha, tara } = world.people;
  await db('UPDATE room_booking SET cardno = ?, bookedBy = ?, status = ? WHERE bookingid = ?', [tara.cardno, asha.cardno, 'checkedin', world.bookings.hetalStay]);
  await db('UPDATE transactions SET cardno = ? WHERE bookingid = ?', [asha.cardno, world.bookings.hetalStay]);
  const page = await staff('roomAdmin', CHECKOUT);
  await enter(page, asha.cardno);
  await expect(result(page)).toContainText('no active checked-in room or flat');
  await press(page, 'Dismiss / Scan Next');

  await enter(page, tara.cardno);
  await expect(page.locator('#confirmNote')).toContainText("₹2100 will be added to the booker's wallet (Asha Mehta)");
  await press(page, 'Confirm Check-Out');
  await expect(result(page)).toContainText('Check-Out Successful!');
  await expect(result(page)).toContainText("booker's wallet");
  expect(await roomCredit(db, asha.cardno)).toBe(2100);
  expect(await roomCredit(db, tara.cardno)).toBe(0);
});

test('the check-out only kiosk handles a room and a flat together, and a failure', async ({ staff, stack, world, db }) => {
  await stack.control('POST /clock', { at: '10:00' });
  const { vikram } = world.people;
  await stay(db, { id: 'k-flat', table: 'flat_booking', cardno: vikram.cardno, from: -1, to: 0, status: 'checkedin', place: 101 });
  const page = await staff('roomAdmin', CHECKOUT);
  await stack.control('POST /network', { mode: 'down', match: '/stay/(flat_)?checkout/' });
  await enter(page, vikram.cardno);
  await press(page, 'Confirm Check-Out');
  await expect(result(page)).toContainText('Unable to connect to server');
  await press(page, 'Dismiss / Scan Next');
  await stack.control('POST /network', { mode: 'up' });

  await enter(page, vikram.cardno);
  await expect(page.locator('#confirmRoomNo')).toHaveText('21A & 101');
  await press(page, 'Confirm Check-Out');
  await expect(result(page)).toContainText('Check-Out Successful!');
  expect([await statusOf(db, world.bookings.vikramStay), await statusOf(db, 'k-flat', 'flat_booking')]).toEqual(['checkedout', 'checkedout']);
});

test('staff who do not run the desk cannot open the kiosk or call it', async ({ staff, api, world, db }) => {
  for (const [method, path] of [
    ['GET', `/admin/stay/kiosk/bookings/${world.people.hetal.cardno}`],
    ['PUT', `/admin/stay/checkin/${world.bookings.hetalStay}`],
    ['PUT', `/admin/stay/checkout/${world.bookings.vikramStay}`]
  ]) {
    expect((await api(method, path, null, 'gateAdmin')).status, path).toBe(401);
    expect((await api(method, path)).status, path).toBeGreaterThanOrEqual(400);
  }
  // The kiosk login may check people in and out, but not book or cancel.
  expect((await api('POST', '/admin/stay/bookForMumukshu', { cardno: world.people.asha.cardno }, 'kioskAdmin')).status).toBe(403);
  expect((await api('PUT', `/admin/bookings/cancel/room/${world.bookings.hetalStay}`, null, 'kioskAdmin')).status).toBe(403);
  expect(await statusOf(db, world.bookings.hetalStay)).toBe('pending checkin');
  const page = await staff('gateAdmin', KIOSK);
  await page.waitForURL('**/admin/adminhome.html');
});
