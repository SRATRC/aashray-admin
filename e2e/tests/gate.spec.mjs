// The gate: letting people in and out by QR code or card tap, online and offline, and the gate reports.
import { test, expect } from '../test.mjs';

const gate = (name) => `/admin/gate/${name}.html`;
// The browser's own QR reader never answers in a headless browser, so the page uses the library it ships with.
const readWithLibrary = (context) => context.addInitScript(() => { delete window.BarcodeDetector; });
const alertBox = (page) => page.locator('#alert');
// "Ready to scan..." gives way to "Scanning..." while the camera looks.
const ready = (page) => expect(page.locator('#qr-status')).toHaveText(/Ready to scan|Scanning\.\.\./);
const tap = async (page, cardno) => {
  await page.getByLabel('Tap your card:').fill(cardno);
  await page.getByLabel('Tap your card:').press('Enter');
};
const records = (db, cardno) => db('SELECT status, updatedBy FROM gate_record WHERE cardno = ? ORDER BY id', [cardno]);
const whereIs = async (db, cardno) => (await db('SELECT status FROM card_db WHERE cardno = ?', [cardno]))[0].status;

test('the gate menu leads to scanning a member in, then another, by QR code', async ({ staff, world, db, camera, context }) => {
  await readWithLibrary(context);
  const { asha, tricky } = world.people;
  const page = await staff('gateAdmin', gate('index'));
  await page.locator('a[href="gateIn.html"]').click();
  await ready(page);

  await camera(page, `cardnumber=${asha.cardno}`);
  await expect(alertBox(page)).toHaveText('Success');
  await expect(page.locator('#qr-status')).toHaveText(`✅ QR Code Scanned: ${asha.cardno} (Asha Mehta)`);
  expect(await records(db, asha.cardno)).toEqual([{ status: 'onprem', updatedBy: 'gateAdmin' }]);
  expect(await whereIs(db, asha.cardno)).toBe('onprem');

  await camera(page, null);
  await page.getByRole('button', { name: 'Scan Another' }).click();
  await camera(page, tricky.cardno);
  await expect(page.locator('#qr-status')).toContainText(`(${tricky.name})`);
  expect(await records(db, tricky.cardno)).toHaveLength(1);
});

test('scanning a member out by QR code, and refusing codes that are not a card', async ({ staff, world, db, camera, context }) => {
  await readWithLibrary(context);
  const { vikram } = world.people;
  const page = await staff('gateAdmin', gate('gateOut'));
  await ready(page);
  await camera(page, vikram.cardno);
  await expect(page.locator('#qr-status')).toContainText('(Vikram Savla)');
  expect(await whereIs(db, vikram.cardno)).toBe('offprem');
  expect(await records(db, vikram.cardno)).toEqual([{ status: 'onprem', updatedBy: 'gateAdmin' }, { status: 'offprem', updatedBy: 'gateAdmin' }]);

  for (const [code, message] of [['cardnumber=', 'Invalid QR Code'], ['nobody-here', 'User not found']]) {
    await camera(page, null);
    await page.getByRole('button', { name: 'Scan Another' }).click();
    await ready(page);
    await camera(page, code);
    await expect(alertBox(page)).toHaveText(message);
  }
  expect((await db('SELECT COUNT(*) AS n FROM gate_record'))[0].n).toBe(4);
});

test('tapping cards lets people in and out, and says when a card is unknown', async ({ staff, world, db }) => {
  const { asha } = world.people;
  const page = await staff('gateAdmin', gate('gateInTap'));
  await tap(page, asha.cardno);
  await expect(alertBox(page)).toHaveText(`Success (Card: ${asha.cardno}, Name: Asha Mehta)`);
  await expect(page.getByLabel('Tap your card:')).toHaveValue('');
  expect(await whereIs(db, asha.cardno)).toBe('onprem');
  await tap(page, '0000');
  await expect(alertBox(page)).toHaveText('User not found');

  await page.goto(process.env.E2E_PANEL_URL + gate('gateOutTap'));
  await tap(page, asha.cardno);
  await expect(alertBox(page)).toContainText('Name: Asha Mehta');
  expect(await whereIs(db, asha.cardno)).toBe('offprem');
  await tap(page, '0000');
  await expect(alertBox(page)).toHaveText('User not found');
  expect((await records(db, asha.cardno)).map((r) => r.status)).toEqual(['onprem', 'offprem']);
});

for (const [name, word, status] of [['gateInTap', 'entry', 'onprem'], ['gateOutTap', 'exit', 'offprem']]) {
  test(`cards tapped with no internet at ${name} are kept and sent later with the time of the tap`, async ({ staff, context, world, db }) => {
    const { asha, dev } = world.people;
    const page = await staff('gateAdmin', gate(name));
    await context.setOffline(true);
    await expect(page.locator('#network-badge')).toContainText('Offline');
    const tappedAt = Date.now();
    await tap(page, asha.cardno);
    await expect(alertBox(page)).toHaveText(`📦 Saved Offline: Gate ${word} for ${asha.cardno} queued.`);
    await tap(page, asha.cardno);
    await expect(alertBox(page)).toContainText('already tapped offline');
    await tap(page, '0000');
    await tap(page, dev.cardno);
    await expect(page.locator('#queue-count')).toHaveText('3 Pending Scans');
    expect((await db('SELECT COUNT(*) AS n FROM gate_record WHERE cardno IN (?, ?)', [asha.cardno, dev.cardno]))[0].n).toBe(0);

    await context.setOffline(false);
    await expect(alertBox(page)).toContainText('2 offline gate check-');
    await expect(alertBox(page)).toContainText('(1 failed)');
    await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
    const stored = await db('SELECT status, createdAt FROM gate_record WHERE cardno = ?', [asha.cardno]);
    expect(stored).toHaveLength(1);
    expect(stored[0].status).toBe(status);
    expect(Math.abs(new Date(`${stored[0].createdAt}`.replace(' ', 'T').replace(/Z?$/, 'Z')) - tappedAt)).toBeLessThan(5000);
  });

  test(`${name} keeps the tap when the server cannot be reached, and Sync Now sends it`, async ({ staff, stack, world, db }) => {
    const { asha } = world.people;
    const page = await staff('gateAdmin', gate(name));
    await stack.control('POST /network', { mode: 'down', match: '/gate/(entry|exit)' });
    await tap(page, asha.cardno);
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
    // Still down: the tap stays in the queue.
    await page.getByRole('button', { name: 'Sync Now' }).click();
    await expect(page.getByRole('button', { name: 'Sync Now' })).toBeEnabled();
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');

    await stack.control('POST /network', { mode: 'up' });
    await page.getByRole('button', { name: 'Sync Now' }).click();
    await expect(alertBox(page)).toContainText('Successfully synced 1 offline gate check-');
    await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
    expect((await records(db, asha.cardno)).map((r) => r.status)).toEqual([status]);
  });
}

for (const [name, status] of [['gateIn', 'onprem'], ['gateOut', 'offprem'], ['gateInTap', 'onprem'], ['gateOutTap', 'offprem']]) {
  test(`${name}: scans still waiting when the page was closed are sent when it is opened again`, async ({ staff, world, db }) => {
    test.fail(true, 'known: opening a gate page with saved scans crashes it, so they are never sent and Sync Now stays stuck');
    const { asha } = world.people;
    const page = await staff('gateAdmin', null);
    await page.addInitScript(
      ([key, cardno]) => localStorage.setItem(key, JSON.stringify([{ id: cardno, cardno, scannedAt: new Date().toISOString(), timestampMs: Date.now(), status: 'pending' }])),
      [`${name.replace(/([A-Z])/g, '_$1').toLowerCase()}_offline_queue`, asha.cardno]
    );
    await page.goto(process.env.E2E_PANEL_URL + gate(name));
    await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans', { timeout: 3000 });
    expect((await records(db, asha.cardno)).map((r) => r.status)).toEqual([status]);
  });
}

for (const [name, word, status] of [['gateIn', 'Check-in', 'onprem'], ['gateOut', 'Check-out', 'offprem']]) {
  test(`codes scanned with no internet at ${name} are kept and sent later`, async ({ staff, context, stack, world, db, camera, allow }) => {
    // Pressing Scan Another within a tenth of a second (only a script can) trips a leftover scan loop in the library.
    allow({ page: /qrRegion undefined/ });
    await readWithLibrary(context);
    const { asha } = world.people;
    const page = await staff('gateAdmin', gate(name));
    await ready(page);
    const scan = async (code) => {
      await camera(page, code);
      await expect(page.locator('#qr-status')).toContainText(code);
      await camera(page, null);
    };
    const another = async () => {
      await page.getByRole('button', { name: 'Scan Another' }).click();
      await ready(page);
    };

    await context.setOffline(true);
    await scan(asha.cardno);
    await expect(alertBox(page)).toHaveText(`${word} for ${asha.cardno} saved to offline sync queue.`);
    await another();
    await scan(asha.cardno);
    await expect(alertBox(page)).toContainText('already scanned offline recently');
    await expect(page.locator('#qr-status')).toContainText('Already Queued');
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');

    // Back online while the server still cannot be reached.
    await stack.control('POST /network', { mode: 'down', match: '/gate/(entry|exit)' });
    await context.setOffline(false);
    await expect(alertBox(page)).toContainText('Network error during sync');
    await stack.control('POST /network', { mode: 'up' });
    await page.getByRole('button', { name: 'Sync Now' }).click();
    await expect(alertBox(page)).toContainText('Batch sync completed! 1 gate');
    await expect(page.locator('#queue-count')).toHaveText('0 Pending Scans');
    expect((await records(db, asha.cardno)).map((r) => r.status)).toEqual([status]);

    // A code nobody has is dropped with a message.
    await context.setOffline(true);
    await another();
    await scan('0000');
    await context.setOffline(false);
    await expect(alertBox(page)).toHaveText('Sync failed: 1 item(s) could not be submitted.');
  });

  test(`a scan at ${name} while the server cannot be reached is queued`, async ({ staff, stack, context, world, camera }) => {
    await readWithLibrary(context);
    const page = await staff('gateAdmin', gate(name));
    await ready(page);
    await stack.control('POST /network', { mode: 'down', match: '/gate/(entry|exit)' });
    await camera(page, world.people.asha.cardno);
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
    await expect(page.locator('#qr-status')).toContainText('Saved Offline');
  });
}

for (const name of ['gateInTap', 'gateIn']) {
  test(`${name}: offline scans survive a login that has run out before they are sent`, async ({ staff, context, world, camera }) => {
    test.fail(true, 'known: when the login has expired, the queued scans are deleted instead of being kept until staff sign in again');
    await readWithLibrary(context);
    const page = await staff('gateAdmin', gate(name));
    if (name === 'gateIn') await ready(page);
    await context.setOffline(true);
    if (name === 'gateIn') await camera(page, world.people.asha.cardno);
    else await tap(page, world.people.asha.cardno);
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');

    await page.evaluate(() => sessionStorage.setItem('token', 'old.expired.token'));
    const refused = page.waitForResponse((r) => /\/gate\/entry/.test(r.url()) && r.status() === 401);
    await context.setOffline(false);
    await refused;
    await expect(page.getByRole('button', { name: 'Sync Now' })).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#queue-count')).toHaveText('1 Pending Scan');
  });
}

test('a gate device with no camera permission says so', async ({ staff, context }) => {
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  const page = await staff('gateAdmin', gate('gateIn'));
  await expect(page.getByText('Scanner initialization failed')).toBeVisible();
});

// Yesterday and the day before, as stored (UTC) and as the reports show them (India time).
const before = (n) => new Date(Date.now() + 5.5 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
const shown = (date) => {
  const [year, month, day] = date.split('-').map(Number);
  return `${day} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[month - 1]} ${year}`;
};

/** Adds one guest on the premises with two gate records, so every report has a row. */
async function addGuest(db, world) {
  const { tara } = world.people;
  await db("UPDATE card_db SET status = 'onprem' WHERE cardno = ?", [tara.cardno]);
  await db(`INSERT INTO gate_record (cardno, status, updatedBy, createdAt, updatedAt) VALUES
    (?, 'offprem', 'gateAdmin', ?, ?),
    (?, 'onprem', 'gateAdmin', ?, ?)`,
    [[`${before(2)} 03:30:00`], [`${before(1)} 08:45:00`]].flatMap(([at]) => [tara.cardno, at, at]));
}

test('the on-premise count leads to the list of each kind of resident', async ({ staff, world, db }) => {
  await addGuest(db, world);
  const page = await staff('gateAdmin', gate('index'));
  await page.locator('a[href="onPremise.html"]').click();
  const counts = page.locator('#totalResidents tr');
  await expect(counts).toHaveCount(4);
  for (const kind of ['PR', 'SEVA KUTIR', 'GUEST', 'MUMUKSHU']) {
    await expect(counts.filter({ has: page.getByRole('cell', { name: kind, exact: true }) }).getByRole('link')).toHaveText('1');
  }
  for (const [kind, title, person] of [
    ['PR', 'PR', 'rohan'], ['SEVA KUTIR', 'Seva Kutir Residents Report', 'mira'], ['GUEST', 'Guests Report', 'tara'], ['MUMUKSHU', 'Mumukshus Report', 'vikram']
  ]) {
    await page.goto(process.env.E2E_PANEL_URL + gate('onPremise'));
    await counts.filter({ has: page.getByRole('cell', { name: kind, exact: true }) }).getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
    const rows = page.locator('#prResidents tr');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(world.people[person].name);
    await expect(rows).toContainText(world.people[person].phone);

    await rows.getByRole('button', { name: 'View History' }).click();
    await expect(page.getByRole('heading', { name: `Gate History for Card No: ${world.people[person].cardno}` })).toBeVisible();
    const history = page.getByRole('row').filter({ hasText: 'gateAdmin' });
    await expect(history).toHaveCount(person === 'tara' ? 2 : 1);
    if (person === 'tara') {
      // Indian time, newest first.
      await expect(history.first()).toContainText('onprem');
      await expect(history.first()).toContainText(`${shown(before(1))}, 2:15 PM`);
      await expect(rows).toContainText(`${shown(before(2))}, 9:00 AM`);
    }
    await page.keyboard.press('Escape');
    await expect(history.first()).toBeHidden();
    await rows.getByRole('button', { name: 'View History' }).click();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(history.first()).toBeHidden();
  }
});

test('the gate records list can be searched and sorted', async ({ staff, world, db }) => {
  await addGuest(db, world);
  const page = await staff('gateAdmin', gate('index'));
  await page.locator('a[href="gateReport.html"]').click();
  const rows = page.locator('#gateRecords tr:visible');
  await expect(rows).toHaveCount(5);
  await page.getByPlaceholder('Search...').fill('tara');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('onprem');
  await expect(rows.first()).toContainText(`${shown(before(1))}, 2:15 PM`);
  await page.getByPlaceholder('Search...').fill('');
  await page.getByRole('columnheader', { name: /Name/ }).getByText('Name', { exact: true }).click();
  await expect(rows.first()).toContainText('Mira Kothari');
});

test('gate reports say when there is nothing to show', async ({ staff, db }) => {
  await db('DELETE FROM gate_record');
  await db("UPDATE card_db SET status = 'offprem'");
  const page = await staff('gateAdmin', gate('gateReport'));
  await expect(page.locator('#gateRecords')).toHaveText('No data available');
  for (const name of ['onPremise', 'totalPR', 'totalSeva', 'totalGuest', 'totalMumukshu']) {
    await page.goto(process.env.E2E_PANEL_URL + gate(name));
    await expect(page.locator('tbody').first()).toContainText('No data available');
  }
});

test('a gate report that cannot reach the server tells staff', async ({ staff, stack }) => {
  const page = await staff('gateAdmin', null);
  await stack.control('POST /network', { mode: 'down', match: '/gate/' });
  for (const [name, message] of [['gateReport', 'gate records'], ['totalPR', 'PR residents'], ['totalSeva', 'Seva Kutir'], ['totalGuest', 'Guests list'], ['totalMumukshu', 'Mumukshu list']]) {
    await page.goto(process.env.E2E_PANEL_URL + gate(name));
    await expect.poll(() => page.dialogs.join(' ')).toContain(message);
  }
});

test('only gate staff can use the gate, on the page and on the server', async ({ staff, api, world, db }) => {
  for (const role of ['roomAdmin', 'officeAdmin', 'kioskAdmin', 'utsavAdminReadOnly']) {
    expect((await api('POST', '/admin/gate/entry', { cardno: world.people.asha.cardno }, role)).status, role).toBeGreaterThanOrEqual(401);
    expect((await api('GET', '/admin/gate/gaterecords', null, role)).status, role).toBeGreaterThanOrEqual(401);
  }
  expect((await api('POST', '/admin/gate/exit', { cardno: world.people.vikram.cardno })).status).toBeGreaterThanOrEqual(400);
  expect((await api('POST', '/admin/gate/entry', { cardno: world.people.asha.cardno, scannedAt: 'yesterday' }, 'gateAdmin')).status).toBe(400);
  expect(await records(db, world.people.asha.cardno)).toEqual([]);
  expect(await whereIs(db, world.people.vikram.cardno)).toBe('onprem');
  const page = await staff('roomAdmin', gate('gateInTap'));
  await page.waitForURL('**/admin/adminhome.html');
});
