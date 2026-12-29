// Visits every page of the panel, so no page can ship broken even when nobody wrote a test for it.
// Also asks the backend for the page's data as every other role the page lets in: a page that lets a role in while the
// backend refuses it the data is an empty page nobody can explain.
import { test, expect } from '../test.mjs';
import { PAGES } from '../pages.mjs';
import { isKnown } from '../known-problems.mjs';

// These pages ask for different data per role (or per team, for forms), so what the first role asked says nothing about the rest.
const differsPerRole = ['forms/create', 'forms/responses', 'common/shortLinks', 'whatsapp/index'].map((x) => `/admin/${x}.html`);

for (const p of PAGES.filter((x) => x.roles)) {
  test(`${p.file} opens without errors`, async ({ staff, stack, tokenFor, world, camera }) => {
    const reads = new Set();
    const first = p.roles.includes('superAdmin') ? 'admin' : p.roles[0];
    const page = await staff(first, null, p.stored(world));
    page.on('request', (r) => r.method() === 'GET' && r.url().startsWith(stack.url) && r.headers().authorization && reads.add(r.url()));
    await page.goto(stack.panel + p.address(world));
    await page.waitForLoadState('networkidle');
    expect(new URL(page.url()).pathname, 'the page did not send its own staff away').toBe(p.path);
    expect((await page.locator('body').innerText()).trim().length, 'the page shows something').toBeGreaterThan(20);
    const errors = page.dialogs.filter((d) => /error|fail|undefined|wrong|not authori[sz]ed/i.test(d) && !isKnown(p.path, d));
    expect(errors, 'no error box on opening').toEqual([]);

    if (differsPerRole.includes(p.path)) return;
    const refused = [];
    for (const role of p.roles.filter((r) => r !== 'superAdmin')) {
      for (const url of reads) {
        const { status } = await fetch(url, { headers: { authorization: `Bearer ${await tokenFor(role)}` } });
        const text = `refused ${role}: ${new URL(url).pathname}`;
        if ([401, 403].includes(status) && !isKnown(p.path, text)) refused.push(text);
      }
    }
    expect(refused, 'the backend gives the page its data for every role the page lets in').toEqual([]);
  });
}
