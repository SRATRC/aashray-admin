// What every staff-panel test starts with. Import { test, expect } from here, not from Playwright.
//   test('…', async ({ staff, world, db, sent }) => {
//     const page = await staff('roomAdmin', '/admin/room/roomBooking.html');
// Each test gets a freshly reset backend. It fails on its own if the page throws an error, the server answers 5xx,
// or anything tries to leave this machine.
import fs from 'node:fs';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { test as base, expect } from '@playwright/test';
import { OUT, PORT, startStack } from './backend.mjs';
import { offset, shiftBrowser } from './day.mjs';
import { answerOutside, servePanel } from './site.mjs';
import { isKnown } from './known-problems.mjs';

export { expect };

const SLOW = Number(process.env.E2E_SLOW || 1); // see playwright.config.mjs

export const test = base.extend({
  stack: [
    async ({}, use, info) => {
      const port = PORT + info.parallelIndex * 10;
      process.env.E2E_PANEL_URL = `http://127.0.0.1:${port + 5}`;
      const stack = await startStack({ port, clockOffset: offset });
      const site = await servePanel(port + 5, stack.url);
      await use({ ...stack, panel: `http://127.0.0.1:${port + 5}`, tokens: {} });
      site.close();
      await stack.stop();
    },
    { scope: 'worker', timeout: 60_000 }
  ],

  /** Every test starts with the world as new, also one that never opens a page. */
  fresh: [
    async ({ stack }, use) => {
      await stack.control('POST /reset');
      if (SLOW > 1) await stack.control('POST /network', { mode: 'slow', ms: 40 * SLOW });
      await use();
    },
    { auto: true }
  ],

  /** Turn off for tests that only knock on many doors: test.use({ coverage: false }) */
  coverage: [true, { option: true }],

  /** People, rooms, events and bookings in the made-up Research Centre. */
  world: async ({ stack }, use) => use(stack.world),

  /** Runs a database query: await db('SELECT status FROM room_booking WHERE bookingid = ?', [id]) */
  db: async ({ stack }, use) => use((sql, values) => stack.control('POST /sql', { sql, values })),

  /** Messages sent so far: await sent() gives { whatsapp, email, push }. */
  sent: async ({ stack }, use) => use(() => stack.control('GET /sent')),

  /** Calls the backend directly, as a member or as staff: await api('POST', '/mumukshu/booking', body, 'roomAdmin') */
  api: async ({ stack }, use) =>
    use(async (method, path, body, role) => {
      const r = await fetch(`${stack.url}/api/v1${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(role && { authorization: `Bearer ${await signIn(stack, role)}` }) },
        ...(body && { body: JSON.stringify(body) })
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    }),

  // Things a test may allow on purpose, for example expected 5xx answers: allow({ server: /payments/ })
  allow: async ({}, use) => {
    const allowed = { page: null, server: null };
    const fn = (more) => Object.assign(allowed, more);
    fn.now = allowed;
    await use(fn);
  },

  watched: async ({ stack, context, allow, coverage, fresh }, use, info) => {
    const refused = [];
    const problems = [];
    await answerOutside(context, refused);
    await shiftBrowser(context);
    const follow = async (page) => {
      if (page.dialogs) return;
      page.dialogs = [];
      page.answer = null; // set to false to press Cancel on the next question, or to text for a prompt
      page.on('dialog', async (d) => {
        page.dialogs.push(d.message());
        const answer = page.answer;
        page.answer = null;
        if (d.type() === 'beforeunload') return d.accept();
        await (answer === false ? d.dismiss() : d.accept(typeof answer === 'string' ? answer : undefined)).catch(() => {});
      });
      const problem = (kind, text) => isKnown(new URL(page.url()).pathname, text) || problems.push([kind, text]);
      page.on('pageerror', (e) => problem('page', `Page error on ${new URL(page.url()).pathname}: ${e.message}`));
      page.on('response', (r) => {
        if (r.status() >= 500) problem('server', `Server answered ${r.status()} to ${r.request().method()} ${r.url().replace(stack.url, '')}`);
        if (r.status() === 404 && r.url().startsWith(stack.panel)) problem('page', `Missing file ${new URL(r.url()).pathname}`);
      });
      const unlessClosed = (e) => {
        if (!page.isClosed()) throw e;
      };
      if (coverage) await countFunctions(page, stack, info).catch(unlessClosed);
      if (SLOW > 1) await slowDown(page).catch(unlessClosed);
      // A page that is itself on its way somewhere, for example back to the list after saving, stops a test that moves on. Then the test asks again.
      for (const move of ['goto', 'reload']) {
        const real = page[move].bind(page);
        page[move] = (...how) => real(...how).catch(async (e) => {
          if (!/interrupted by another navigation|ERR_ABORTED/.test(e.message)) throw e;
          await page.waitForLoadState();
          return real(...how);
        });
      }
    };
    context.on('page', follow);
    await use({ follow, problems, refused });
    for (const page of context.pages()) await page.saveCount?.();
    const real = problems.filter(([kind, text]) => !allow.now[kind]?.test(text)).map(([, text]) => text);
    expect(real, 'nothing broke behind the scenes').toEqual([]);
    expect(refused, 'nothing left this machine').toEqual([]);
  },

  page: async ({ page, watched }, use) => {
    await watched.follow(page);
    await use(page);
  },

  /** The camera of the phone or computer. Hold a QR code in front of it: await camera(page, '1000000101'); null takes it away. */
  camera: async ({ context }, use) => {
    await context.addInitScript(() => {
      delete window.BarcodeDetector; // Chrome's own reader on a Mac cannot read a drawn code; the page's reader can
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 480;
      let picture = null;
      const draw = () => {
        const ink = canvas.getContext('2d');
        ink.fillStyle = '#fff';
        ink.fillRect(0, 0, 480, 480);
        if (picture) ink.drawImage(picture, 100, 100, 280, 280);
      };
      window.__hold = async (src) => {
        const next = src && Object.assign(new Image(), { src });
        await next?.decode();
        picture = next;
      };
      const devices = navigator.mediaDevices;
      devices.getUserMedia = async () => {
        setInterval(draw, 50);
        return canvas.captureStream(20);
      };
      devices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'e2e', groupId: 'e2e', label: 'Back camera' }];
    });
    await use(async (page, text) => page.evaluate((src) => window.__hold(src), text && (await QRCode.toDataURL(text, { width: 280 }))));
  },

  /** The sign-in token of a role, for calling the backend directly. */
  tokenFor: async ({ stack }, use) => use((role) => signIn(stack, role)),

  /** Signs a staff member in and opens a page: await staff('foodAdmin', '/admin/food/addMenu.html').
   *  The third value is anything an earlier page would have left in the browser. */
  staff: async ({ stack, context, page }, use) => {
    let first = true;
    await use(async (role, path = '/admin/adminhome.html', stored = {}) => {
      const target = first ? page : await context.newPage();
      first = false;
      await target.addInitScript(
        ([token, name, stored, key]) => {
          if (window.name === key) return; // only once per tab, so signing out in a test really signs out
          window.name = key;
          sessionStorage.setItem('token', token);
          sessionStorage.setItem('roles', JSON.stringify([name]));
          sessionStorage.setItem('username', name);
          for (const [k, v] of Object.entries(stored)) sessionStorage.setItem(k, v);
        },
        [await signIn(stack, role), role === 'admin' ? 'superAdmin' : role, stored, crypto.randomUUID()]
      );
      if (path) await target.goto(stack.panel + path);
      return target;
    });
  }
});

async function signIn(stack, username) {
  stack.tokens[username] ||= await fetch(`${stack.url}/api/v1/admin/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: stack.world.password })
  }).then(async (r) => (r.ok ? (await r.json()).token : Promise.reject(new Error(`Could not sign in as ${username}`))));
  return stack.tokens[username];
}

/** The page's own code takes longer. The slow connection is the backend's doing, see `fresh`. */
async function slowDown(page) {
  const browser = await page.context().newCDPSession(page);
  await browser.send('Emulation.setCPUThrottlingRate', { rate: SLOW });
}

// Which functions of the panel each test really ran. summary.mjs turns this into the list of untested functions.
async function countFunctions(page, stack, info) {
  const browser = await page.context().newCDPSession(page);
  await browser.send('Profiler.enable');
  await browser.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
  const saving = [];
  const save = async () => {
    const { result } = await browser.send('Profiler.takePreciseCoverage').catch(() => ({ result: [] }));
    const files = {};
    for (const e of result) {
      if (!e.url.startsWith(stack.panel)) continue;
      const into = (files[new URL(e.url).pathname] ??= {});
      for (const f of e.functions) {
        const id = `${f.functionName}@${f.ranges[0].startOffset}`;
        into[id] = Math.max(into[id] || 0, f.ranges[0].count);
      }
    }
    if (Object.keys(files).length) fs.writeFileSync(`${OUT}/coverage/${crypto.randomUUID()}.json`, JSON.stringify({ test: info.file.split('/').pop(), files }));
  };
  // The browser forgets what ran when it leaves a page, so the count is taken while the next page is still on its way (site.mjs waits a moment).
  page.on('request', (r) => r.isNavigationRequest() && r.frame() === page.mainFrame() && page.url().startsWith(stack.panel) && saving.push(save()));
  page.saveCount = () => Promise.race([Promise.all([...saving, save()]), new Promise((ok) => setTimeout(ok, 5000))]);
}

/** Waits until the panel has shown a message box containing this text, and returns it. */
export async function saw(page, text) {
  await expect.poll(() => page.dialogs, { message: `a message box saying ${text}` }).toContainEqual(expect.stringMatching(text));
}

/**
 * Goes to a page next to this one by changing part of the address: await swap(page, 'status=waiting', 'status=pending').
 * After saving, many pages go back to their list by themselves, so it first waits until the address has that part.
 */
export async function swap(page, part, to) {
  await page.waitForURL((u) => (part instanceof RegExp ? part.test(u.href) : u.href.includes(part)));
  await page.goto(page.url().replace(part, to));
}

/** For a button after which the page loads itself again. Without waiting, what the test fills in next is wiped: await loads(page, save.click()) */
export const loads = (page, action) => Promise.all([page.waitForEvent('load'), action]);
