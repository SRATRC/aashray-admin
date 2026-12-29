// Small things the Utsav tests share.
import fs from 'node:fs';
import XLSX from 'xlsx';

export const day = (n) => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Picks a date in the calendar that opens under a date box, the way staff do. */
export async function pick(page, label, iso) {
  const [y, m, d] = iso.split('-').map(Number);
  await page.getByLabel(label, { exact: true }).click();
  const calendar = page.locator('.flatpickr-calendar.open');
  await calendar.locator('.cur-year').fill(String(y));
  await calendar.locator('.cur-year').press('Enter');
  await calendar.locator('.flatpickr-monthDropdown-months').selectOption(String(m - 1));
  await calendar.locator('.flatpickr-day:not(.prevMonthDay):not(.nextMonthDay)').getByText(String(d), { exact: true }).click();
}

/** Presses the button and returns the sheets of the file it downloads. */
export async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const book = XLSX.read(fs.readFileSync(await file.path()), { type: 'buffer', raw: true });
  const sheets = Object.fromEntries(book.SheetNames.map((n) => [n, XLSX.utils.sheet_to_json(book.Sheets[n], { defval: '' })]));
  return { name: file.suggestedFilename(), sheets, first: sheets[book.SheetNames[0]] };
}

export const row = (page, text) => page.locator('tbody tr').filter({ hasText: text }).first();

/** The pencil links are drawn by an icon font that is not loaded here, so they have no size to aim at. */
export const pencil = (scope, title) => scope.getByTitle(title).dispatchEvent('click');
