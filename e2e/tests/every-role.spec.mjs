// Every role tries every page: it either gets in or is sent away, exactly as the page says. Signed-out people get nothing.
import { test, expect } from '../test.mjs';
import { PAGES } from '../pages.mjs';

test.use({ coverage: false });

const guarded = PAGES.filter((p) => p.roles);
const everyRole = [...new Set(guarded.flatMap((p) => p.roles))].filter((r) => r !== 'superAdmin').sort();
const sentTo = ['/admin/adminhome.html', '/admin/index.html', '/admin/room/selfKiosk.html'];

/** Tries each page and returns the ones that did not send this person away. Loads only the page and its role check. */
async function openAnyway(page, stack, pages) {
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().resourceType() === 'document') return sentTo.includes(pathname) ? route.fulfill({ contentType: 'text/html', body: 'sent away' }) : route.continue();
    return /roleCheck\.js|sessionstorage\.js/.test(pathname) || pages.some((p) => p.path.replace('.html', '.js') === pathname) ? route.continue() : route.abort();
  });
  const open = [];
  for (const p of pages.filter((x) => !sentTo.includes(x.path))) {
    await page.goto(stack.panel + p.path, { waitUntil: 'commit' });
    await page.waitForURL((u) => sentTo.includes(u.pathname), { waitUntil: 'commit', timeout: 3_000 }).catch(() => open.push(p.path));
  }
  return open;
}

for (const role of everyRole) {
  test(`${role} is kept out of every page not meant for them`, async ({ staff, stack, watched }) => {
    const page = await staff(role, guarded.find((p) => p.roles.includes(role)).path);
    // A page that turns someone away may also sign them out; sign them in again for the next one.
    const login = await page.evaluate(() => ({ ...sessionStorage }));
    await page.addInitScript((kept) => Object.assign(sessionStorage, kept), login);
    expect(await openAnyway(page, stack, guarded.filter((p) => !p.roles.includes(role))), `pages ${role} could open but should not`).toEqual([]);
    watched.problems.length = 0; // half-loaded pages report errors that no person would see
  });
}

test('nobody gets in without signing in', async ({ page, stack, watched }) => {
  expect(await openAnyway(page, stack, guarded), 'pages open to anyone').toEqual([]);
  watched.problems.length = 0;
});
