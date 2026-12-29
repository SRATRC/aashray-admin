# Checks for the staff panel

```
cd e2e
npm ci                 # once
npm run lint           # 3 seconds: broken names, missing files, unescaped names, money added as text
npm test               # the whole panel in a real browser, against the real backend
npm test -- travel     # only the tests with "travel" in the file name
npm run report         # what happened: every step, screenshot and request of a failed test
```

You need `aashray-backend` next to this project (or `AASHRAY_BACKEND=/path/to/it`) and MySQL installed. The tests start
their own backend and their own empty database, fill it with made-up people, and never touch a real server.

## Write a test

```js
import { test, expect, saw } from '../test.mjs';

test('kitchen staff add a menu for a day', async ({ staff, world, db }) => {
  const page = await staff('foodAdmin', '/admin/food/addMenu.html');   // signed in as that role
  await page.getByLabel('Date').fill(world.today);
  await page.getByRole('button', { name: 'Save' }).click();
  await saw(page, /added/i);                                            // the message box it showed
  expect(await db('SELECT lunch FROM menu WHERE date = ?', [world.today])).toEqual([{ lunch: 'Dal, Rice' }]);
});
```

- `world` has the people, rooms, events and bookings: `world.people.hetal`, `world.bookings.hetalStay`. What each person is
  good for is written in the backend's `e2e/world.mjs`.
- `db` reads the database, `sent()` gives the WhatsApp messages, emails and notifications, `api` calls the backend directly.
- `stack.control('POST /clock', { at: '19:30' })` changes the time of day. `stack.control('POST /pay', { orderId })` pays.
- `camera(page, '1000000101')` holds a QR code in front of the camera.
- A test fails by itself when the page throws an error, the backend answers 5xx, or something tries to reach the internet.
- Test what a person does and sees, then check what was stored. Include one thing that must be refused.
- `E2E_SLOW=5 npm test -- travel` plays a slow computer on a slow connection. A new test should pass there too; if it does
  not, it clicks faster than the page is ready, or the page has a fault that only quick typing hides.
