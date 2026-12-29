// Satshrut: the session calendar, bulk upload, settings and the player. The browser thinks it is 5 March 2031.
import fs from 'node:fs';
import XLSX from 'xlsx';
import { test, expect, saw } from '../test.mjs';

test.beforeEach(async ({ db, watched }) => {
  await db('DELETE FROM satshrut_sessions');
});

const add = (db, date, video = 'abcdefghij1', { start = 0, end = 600, status = 'active', notes = null } = {}) =>
  db(
    `INSERT INTO satshrut_sessions (session_date, youtube_video_id, youtube_url, video_start_seconds, video_end_seconds,
     status, notes, playback_speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, 1, NOW(), NOW())`,
    [date, video, video === 'none' ? null : `https://youtu.be/${video}`, start, end, status, notes]
  );

const rows = (db) => db("SELECT DATE_FORMAT(session_date, '%Y-%m-%d') AS d, youtube_video_id AS v, status, notes FROM satshrut_sessions ORDER BY session_date");
const dates = async (db) => (await rows(db)).map((r) => `${r.d} ${r.v}`);

// A stand-in for YouTube's player that a test can drive.
const YOUTUBE = `
window.yt = { players: {}, loads: [], seeks: [], rate: 1 };
window.YT = {
  PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 },
  Player: function (id, opts) {
    const me = yt.players[id] = this;
    let time = 0;
    me.getDuration = () => 600;
    me.getCurrentTime = () => time;
    me.at = (t) => { time = t; };
    me.loadVideoById = (v) => { time = v.startSeconds || 0; yt.loads.push(v); };
    me.cueVideoById = () => {};
    me.seekTo = (t) => { time = t; yt.seeks.push(t); };
    me.playVideo = me.stopVideo = () => {};
    me.setPlaybackRate = (r) => { yt.rate = r; };
    me.getIframe = () => document.createElement('iframe');
    me.emit = (data) => opts.events.onStateChange?.({ data });
    setTimeout(() => opts.events?.onReady?.({ target: me }), 0);
  }
};
window.onYouTubeIframeAPIReady?.();
`;

async function open(staff, stack, path, { youtube = false, role = 'satshrutAdmin' } = {}) {
  const page = await staff(role, null);
  await page.clock.setFixedTime(new Date('2031-03-05T10:00:00+05:30'));
  if (youtube) await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: YOUTUBE }));
  await page.goto(`${stack.panel}/admin/satshrut/${path}`);
  return page;
}

async function calendar(staff, stack, options) {
  const page = await open(staff, stack, 'manageSessions.html', options);
  await expect(page.getByRole('heading', { name: 'March 2031' })).toBeVisible();
  return page;
}

const day = (page, n) => page.locator('.cal-day').filter({ has: page.locator('.day-num', { hasText: new RegExp(`^${n}$`) }) });

async function fillVideo(box, url, start, end) {
  await box.getByLabel('YouTube Video 1 URL').fill(url);
  await box.getByLabel('YouTube Video 1 URL').blur(); // leaving the link may fill in the start by itself
  await box.getByLabel('Start Time (HH:MM:SS)').first().fill(start);
  await box.getByLabel('End Time (HH:MM:SS)').first().fill(end);
}

test('a session is added from an empty day, with two videos, speed and notes shown as plain text', async ({ staff, stack, db }) => {
  const page = await calendar(staff, stack);
  await day(page, 4).click();
  const box = page.locator('#createModal');
  await expect(box.getByLabel('Session Date')).toHaveValue('2031-03-04');
  await fillVideo(box, 'https://www.youtube.com/watch?v=abcdefghij1&t=9', '00:05:00', '00:30:00');
  await expect(box.getByText('▶ Duration: 25 min')).toBeVisible();
  await box.getByLabel('Playback Speed').selectOption('1.25');
  await box.getByLabel(/Video 1 Notes/).fill('<b>Part 1</b> & more');
  await box.getByLabel('YouTube Video 2 URL').fill('https://youtu.be/abcdefghij2');
  await box.getByLabel('Start Time (HH:MM:SS)').nth(1).fill('00:00:00');
  await box.getByLabel('End Time (HH:MM:SS)').nth(1).fill('00:10:00');
  await box.locator('#createSubmitBtn').click();

  // 25 minutes at 1.25x plus 10 minutes
  await expect(day(page, 4).getByText('▶ 30 min 1.25x')).toBeVisible();
  await expect(day(page, 4).getByText('<b>Part 1</b> & more')).toBeVisible();
  const [s] = await db('SELECT * FROM satshrut_sessions');
  expect(s).toMatchObject({ youtube_video_id: 'abcdefghij1', video_start_seconds: 300, video_end_seconds: 1800, youtube2_video_id: 'abcdefghij2', video2_end_seconds: 600, notes: '<b>Part 1</b> & more' });
  expect(Number(s.playback_speed)).toBe(1.25);
  expect(page.dialogs).toEqual([]);
});

test('wrong entries are refused with the reason and nothing is saved', async ({ staff, stack, db }) => {
  await add(db, '2031-03-07');
  const page = await calendar(staff, stack);
  await page.getByRole('button', { name: '➕ Add Session' }).click();
  const box = page.locator('#createModal');
  const save = box.locator('#createSubmitBtn');
  const refused = async (message) => {
    await save.click();
    await expect(box.locator('#createAlert')).toHaveText(message);
  };
  await fillVideo(box, 'https://youtu.be/abcdefghij1', '5:00', '00:10:00');
  await refused(/Use HH:MM:SS format/);
  await fillVideo(box, 'https://youtu.be/abcdefghij1', '00:00:00', '00:00:00');
  await refused('Video 1 End Time must be greater than 00:00:00');
  await fillVideo(box, 'https://youtu.be/abcdefghij1', '00:10:00', '00:05:00');
  await refused('Video 1 End Time must be after Start Time');
  await fillVideo(box, 'https://example.invalid/not-youtube', '00:00:00', '00:05:00');
  await refused('Invalid YouTube Video 1 URL or ID');
  await fillVideo(box, 'https://youtu.be/abcdefghij1', '00:00:00', '00:05:00');
  await box.getByLabel(/Meditation Audio 1/).fill('https://example.invalid/a');
  await refused('Invalid Audio 1 YouTube URL');
  await box.getByLabel(/Meditation Audio 1/).fill('');
  await box.getByLabel('YouTube Video 2 URL').fill('https://youtu.be/abcdefghij2');
  await refused('Use HH:MM:SS format for Video 2 timestamps');
  await box.getByLabel('Start Time (HH:MM:SS)').nth(1).fill('00:09:00');
  await box.getByLabel('End Time (HH:MM:SS)').nth(1).fill('00:01:00');
  await refused('Video 2 End Time must be after Start Time');
  await box.getByLabel('YouTube Video 2 URL').fill('');
  await box.getByLabel('Session Date').fill('2031-03-07');
  await refused('A session already exists for 2031-03-07');
  expect(await rows(db)).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
});

test('a Monday gets a warning, two quick clicks save once, and a dead connection says so', async ({ staff, stack, db }) => {
  const page = await calendar(staff, stack);
  await day(page, 10).click();
  const box = page.locator('#createModal');
  await expect(box.getByText('Mondays and Thursdays are typically no-session days')).toBeVisible();
  await fillVideo(box, 'https://youtu.be/abcdefghij1', '00:00:00', '00:05:00');
  await stack.control('POST /network', { mode: 'down', match: '/satshrut/session' });
  await box.locator('#createSubmitBtn').click();
  await expect(box.locator('#createAlert')).toHaveText('Network error. Please try again.');
  await stack.control('POST /network', { mode: 'up' });
  await box.locator('#createSubmitBtn').dblclick();
  await saw(page, /falls on a no-session day/);
  await expect(day(page, 10).getByText('▶ 5 min')).toBeVisible();
  expect(await rows(db)).toHaveLength(1);
});

test('the next part of a video starts where the last day stopped, and cannot run past the video', async ({ staff, stack, db }) => {
  await add(db, '2031-03-04', 'abcdefghij1', { end: 300, notes: 'Part 1' });
  const page = await calendar(staff, stack, { youtube: true });
  await day(page, 5).click();
  const box = page.locator('#createModal');
  await box.getByLabel('Continue from last day?').check();
  await expect(box.getByLabel('YouTube Video 1 URL')).toHaveValue('https://youtu.be/abcdefghij1');
  await expect(box.getByLabel('Start Time (HH:MM:SS)').first()).toHaveValue('00:05:00');
  await expect(box.getByLabel(/Video 1 Notes/)).toHaveValue('Part 1');
  await box.getByLabel('Continue from last day?').uncheck();
  await expect(box.getByLabel('Start Time (HH:MM:SS)').first()).toHaveValue('');

  // typing a link already used fills the start by itself
  await box.getByLabel('YouTube Video 1 URL').fill('https://youtu.be/abcdefghij1');
  await box.getByLabel('Start Time (HH:MM:SS)').first().click();
  await expect(box.getByLabel('Start Time (HH:MM:SS)').first()).toHaveValue('00:05:00');
  await expect(box.getByText('Video length: 00:10:00')).toBeVisible();
  await box.getByLabel('End Time (HH:MM:SS)').first().fill('00:20:00');
  await box.locator('#createSubmitBtn').click();
  await expect(box.locator('#createAlert')).toHaveText('End time 00:20:00 exceeds video length (00:10:00)');
  await box.getByRole('button', { name: 'Cancel' }).first().click();
  expect(await rows(db)).toHaveLength(1);
});

test('a session is changed, turned into a holiday, turned back and deleted', async ({ staff, stack, db }) => {
  await add(db, '2031-03-04', 'abcdefghij1', { notes: 'Old title' });
  const page = await calendar(staff, stack);
  const box = page.locator('#editModal');

  await day(page, 4).getByText('Old title').click();
  await expect(box.getByLabel('End Time (HH:MM:SS)').first()).toHaveValue('00:10:00');
  await box.getByLabel('End Time (HH:MM:SS)').first().fill('00:00:00');
  await box.locator('#editSubmitBtn').click();
  await expect(box.locator('#editAlert')).toHaveText('Video 1 End Time must be greater than 00:00:00');
  await box.getByLabel('End Time (HH:MM:SS)').first().fill('00:45:00');
  await box.getByLabel(/Video 1 Notes/).fill('New title');
  await box.locator('#editSubmitBtn').click();
  await expect(day(page, 4).getByText('▶ 45 min')).toBeVisible();

  await day(page, 4).getByText('New title').click();
  page.answer = false; // Cancel on the reason question keeps the session
  await box.locator('#toggleNoSessionBtn, #toggleNoSessionBtnTop').first().click();
  await expect.poll(() => page.dialogs.length).toBe(1);
  page.answer = 'Holiday';
  await box.locator('#toggleNoSessionBtnTop').click();
  await expect(day(page, 4).getByText('No session — Holiday')).toBeVisible();
  expect(await rows(db)).toMatchObject([{ status: 'inactive', notes: 'Holiday' }]);

  await day(page, 4).click();
  await box.getByRole('button', { name: '✅ Enable Session' }).first().click();
  await expect(day(page, 4).getByText('▶ 45 min')).toBeVisible();

  await day(page, 4).getByText('Holiday').click();
  page.answer = false;
  await box.getByRole('button', { name: '🗑 Delete' }).first().click();
  await saw(page, /Delete session for .*4 Mar 2031/);
  expect(await rows(db)).toHaveLength(1);
  await box.getByRole('button', { name: '🗑 Delete' }).first().click();
  await expect(day(page, 4).getByText('+')).toBeVisible();
  expect(await rows(db)).toEqual([]);
});

test('an empty day can be marked as no-session and enabled again, which clears it', async ({ staff, stack, db }) => {
  const page = await calendar(staff, stack);
  await day(page, 5).click();
  page.answer = 'Maintenance';
  await page.locator('#createModal').getByRole('button', { name: '🚫 Mark as No-Session Day' }).first().click();
  await expect(day(page, 5).getByText('No session — Maintenance')).toBeVisible();
  expect(await rows(db)).toMatchObject([{ d: '2031-03-05', status: 'inactive' }]);
  await day(page, 5).click();
  await page.locator('#editModal').getByRole('button', { name: '✅ Enable Session' }).first().click();
  await expect(day(page, 5).getByText('+')).toBeVisible();
  expect(await rows(db)).toEqual([]);
});

test('the reason on a no-session day can be corrected', async ({ staff, stack, db }) => {
  test.fail(true, 'known: saving an edited no-session day is refused as an invalid YouTube link, because the form sends the placeholder "none"');
  await add(db, '2031-03-05', 'none', { end: 1, status: 'inactive', notes: 'Holidy' });
  const page = await calendar(staff, stack);
  await day(page, 5).click();
  const box = page.locator('#editModal');
  await box.getByLabel(/Video 1 Notes/).fill('Holiday');
  await box.locator('#editSubmitBtn').click();
  await expect(day(page, 5).getByText('No session — Holiday')).toBeVisible({ timeout: 3000 });
});

test('a session is moved, swapped, and written over only after a yes', async ({ staff, stack, db }) => {
  await add(db, '2031-03-04', 'aaaaaaaaaaa');
  await add(db, '2031-03-05', 'bbbbbbbbbbb');
  const page = await calendar(staff, stack);
  const box = page.locator('#moveModal');
  const move = async (from, to, mode) => {
    await page.getByRole('button', { name: '↔ Move Session' }).click();
    await box.locator('#moveSourceDate').fill(from);
    await box.locator('#moveTargetDate').fill(to);
    if (mode) await box.locator(`input[value="${mode}"]`).check();
    await box.getByRole('button', { name: 'Apply Move' }).click();
  };
  await move('2031-03-04', '2031-03-04');
  await expect(box.getByText('Source and target dates must be different.')).toBeVisible();
  await page.keyboard.press('Escape');
  await move('2031-03-20', '2031-03-21');
  await expect(box.getByText('No session found for date 2031-03-20')).toBeVisible();
  await page.keyboard.press('Escape');
  await move('2031-03-04', '2031-03-05', 'swap');
  await expect(box).toBeHidden();
  await expect.poll(() => dates(db)).toEqual(['2031-03-04 bbbbbbbbbbb', '2031-03-05 aaaaaaaaaaa']);

  page.answer = false;
  await move('2031-03-04', '2031-03-05');
  await saw(page, /Do you want to overwrite it/);
  expect(await rows(db)).toHaveLength(2);
  await box.getByRole('button', { name: 'Apply Move' }).click();
  await expect(box).toBeHidden();
  expect(await dates(db)).toEqual(['2031-03-05 bbbbbbbbbbb']);

  // the same window opens from a session, with its date filled in
  await expect(day(page, 4).getByText('▶')).toHaveCount(0);
  await expect(day(page, 5).getByText('▶')).toBeVisible();
  await day(page, 5).locator('.day-num').click();
  await page.locator('#editModal').getByRole('button', { name: '↔ Move Date' }).first().click();
  await expect(box.locator('#moveSourceDate')).toHaveValue('2031-03-05');
  await box.locator('#moveTargetDate').fill('2031-03-07');
  await box.getByRole('button', { name: 'Apply Move' }).click();
  await expect(day(page, 7).getByText('▶ 10 min')).toBeVisible();
});

test('the schedule shifts a day forward and back, stepping over Mondays, Thursdays and an Utsav', async ({ staff, stack, db }) => {
  await db("UPDATE utsav_db SET start_date = '2031-03-08', end_date = '2031-03-09' WHERE id = 1");
  await add(db, '2031-03-05', 'aaaaaaaaaaa'); // Wednesday
  await add(db, '2031-03-07', 'bbbbbbbbbbb'); // Friday, the day before the Utsav
  const page = await calendar(staff, stack);
  await expect(day(page, 8).getByText('No session — Utsav')).toBeVisible();
  const box = page.locator('#shiftModal');
  const shift = async (from, direction) => {
    await page.getByRole('button', { name: '⏩ Shift Schedule' }).click();
    await box.locator('#shiftFromDate').fill(from);
    await box.locator(`input[value="${direction}"]`).check();
    await box.getByRole('button', { name: 'Shift Sessions' }).click();
  };
  page.answer = false;
  await shift('2031-03-05', 'forward');
  await saw(page, /shift all scheduled sessions/);
  expect(await dates(db)).toEqual(['2031-03-05 aaaaaaaaaaa', '2031-03-07 bbbbbbbbbbb']);
  await box.getByRole('button', { name: 'Shift Sessions' }).click();
  await expect(box).toBeHidden();
  expect(await dates(db)).toEqual(['2031-03-07 aaaaaaaaaaa', '2031-03-11 bbbbbbbbbbb']);
  await shift('2031-03-07', 'backward');
  await expect(box).toBeHidden();
  expect(await dates(db)).toEqual(['2031-03-05 aaaaaaaaaaa', '2031-03-07 bbbbbbbbbbb']);

  await add(db, '2031-03-04', 'ccccccccccc');
  await shift('2031-03-05', 'backward');
  await expect(box.getByText('Cannot shift backward: Date 2031-03-04 already has an existing scheduled session.')).toBeVisible();
  expect(await rows(db)).toHaveLength(3);
});

test('a holiday stays on its date when the schedule is shifted', async ({ staff, stack, db }) => {
  test.fail(true, 'known: Shift Schedule moves no-session markers along with the sessions, so a session lands on the holiday');
  await add(db, '2031-03-04', 'aaaaaaaaaaa');
  await add(db, '2031-03-05', 'none', { end: 1, status: 'inactive', notes: 'Holiday' });
  const page = await calendar(staff, stack);
  await page.getByRole('button', { name: '⏩ Shift Schedule' }).click();
  await page.locator('#shiftFromDate').fill('2031-03-04');
  await page.getByRole('button', { name: 'Shift Sessions' }).click();
  await expect(page.locator('#shiftModal')).toBeHidden();
  expect((await rows(db)).find((r) => r.d === '2031-03-05')).toMatchObject({ status: 'inactive', notes: 'Holiday' });
});

test('the Monday Bhakti rotation is shown on the calendar and can be shifted by a week', async ({ staff, stack, db }) => {
  const videos = [1, 2, 3, 4].map((n) => ({ youtube_id: `bhaktivid0${n}`, youtube_url: `https://youtu.be/bhaktivid0${n}`, start_seconds: 0, end_seconds: 300 }));
  await db('UPDATE satshrut_config SET bhakti_videos = ?, bhakti_offset = 0', [JSON.stringify(videos)]);
  const page = await calendar(staff, stack);
  await expect(day(page, 3).getByText('🙏 Bhakti Week 4 ▶')).toBeVisible();
  await expect(day(page, 10).getByText('🙏 Bhakti Week 1 ▶')).toBeVisible();
  page.answer = false;
  await page.getByRole('button', { name: /Shift Bhakti/ }).click();
  await saw(page, /Shift the Monday Bhakti rotation/);
  await page.getByRole('button', { name: /Shift Bhakti/ }).click();
  await expect(day(page, 3).getByText('🙏 Bhakti Week 1 ▶')).toBeVisible();
  expect((await db('SELECT bhakti_offset FROM satshrut_config'))[0].bhakti_offset).toBe(1);

  await page.locator('.cal-nav-btn').nth(1).click();
  await expect(page.getByRole('heading', { name: 'April 2031' })).toBeVisible();
  await page.locator('.cal-nav-btn').nth(0).click();
  await day(page, 3).getByText('🙏 Bhakti Week 1 ▶').click();
  await expect(page).toHaveURL(/player\.html\?date=2031-03-03/);
  await expect(page.getByRole('heading', { name: 'Satshrut — Monday Bhakti (Bhakti — Week 1)' })).toBeVisible();
});

test('a CSV file is previewed row by row and only the good rows are imported', async ({ staff, stack, db }) => {
  await add(db, '2031-03-07');
  const page = await calendar(staff, stack);
  const csv = [
    '2031-03-04,https://youtu.be/abcdefghij1,0:00:00,05:00,1.5,"Title, with comma"',
    '05/03/2031,https://youtu.be/abcdefghij2,00:00:00,00:10:00,1,<b>x</b>',
    '2031-03-06,https://youtu.be/abcdefghij3,00:00:00,00:10:00,1,Thursday',
    '2031-03-07,https://youtu.be/abcdefghij4,00:00:00,00:10:00,1,Taken',
    '2031-03-08,,00:00:00,00:10:00,1,No link',
    '2031-03-09,https://youtu.be/abcdefghij5,00:10:00,00:05:00,1,Backwards',
    '2031-03-11,https://example.invalid/x,00:00:00,00:10:00,1,Bad link'
  ].join('\n');
  const upload = () => page.locator('#csvFile').setInputFiles({ name: 'march.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await upload();
  const preview = page.locator('#csvPreviewContainer tbody tr');
  await expect(preview).toHaveCount(7);
  await expect(preview.nth(0)).toContainText(/1\.5x.*Title, with comma.*✅ OK/s);
  await expect(preview.nth(1)).toContainText(/<b>x<\/b>.*✅ OK/s);
  await expect(preview.nth(2)).toContainText('⚠️ Mon/Thu (skip)');
  await expect(preview.nth(4)).toContainText('❌ Missing Video 1');
  await expect(preview.nth(5)).toContainText('❌ End 1 ≤ Start 1');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(preview.first()).toBeHidden();

  await upload();
  await page.getByRole('button', { name: '✅ Import' }).click();
  const result = page.locator('#importResultSection');
  await expect(result).toContainText('Created: 2');
  await expect(result).toContainText('Skipped: 2');
  await expect(result).toContainText('Errors: 3');
  await expect(result).toContainText('Session already exists for this date');
  await expect(result).toContainText('Invalid Video 1 YouTube URL');
  expect((await rows(db)).map((r) => [r.d, r.notes])).toEqual([['2031-03-04', 'Title, with comma'], ['2031-03-05', '<b>x</b>'], ['2031-03-07', null]]);
  await expect(day(page, 4).getByText('▶ 3 min 1.5x')).toBeVisible();
});

test('a CSV with the column names the page lists, including speed and notes, imports', async ({ staff, stack }) => {
  test.fail(true, 'known: with a header row holding speed and notes but no second video, the notes are read as a second video link and every row is refused');
  const page = await calendar(staff, stack);
  const csv = 'date,youtube_url,start_time,end_time,speed,notes\n2031-03-04,https://youtu.be/abcdefghij1,00:00:00,00:05:00,1,Morning';
  await page.locator('#csvFile').setInputFiles({ name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.locator('#csvPreviewContainer tbody tr')).toContainText('✅ OK', { timeout: 3000 });
});

test('the sample file and an Excel file can both be imported', async ({ staff, stack, db }, info) => {
  const page = await calendar(staff, stack);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Sample CSV/ }).click()]);
  const sample = info.outputPath('sample.csv');
  await download.saveAs(sample);
  expect(fs.readFileSync(sample, 'utf8').split('\n')).toHaveLength(6);
  await page.locator('#csvFile').setInputFiles(sample);
  await page.getByRole('button', { name: '✅ Import' }).click();
  await expect(page.locator('#importResultSection')).toContainText('Created: 5');

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['date', 'youtube_url', 'start_time', 'end_time', 'youtube2_url', 'start2_time', 'end2_time'],
    ['2031-04-01', 'https://youtu.be/abcdefghij1', '00:00:00', '00:10:00', 'https://youtu.be/abcdefghij2', '00:00:00', '00:05:00']
  ]), 'Sheet1');
  await page.locator('#csvFile').setInputFiles({ name: 'april.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer' }) });
  await expect(page.locator('#csvPreviewContainer tbody tr')).toContainText('✅ OK');
  await page.getByRole('button', { name: '✅ Import' }).click();
  await expect(page.locator('#importResultSection')).toContainText('Created: 1');
  expect(await db("SELECT youtube2_video_id, video2_end_seconds FROM satshrut_sessions WHERE session_date = '2031-04-01'")).toEqual([{ youtube2_video_id: 'abcdefghij2', video2_end_seconds: 300 }]);
});

test('an empty file and a huge file are refused', async ({ staff, stack }) => {
  const page = await calendar(staff, stack);
  await page.locator('#csvFile').setInputFiles({ name: 'empty.csv', mimeType: 'text/csv', buffer: Buffer.from('date,youtube_url\n') });
  await expect(page.getByText('No valid rows found.')).toBeVisible();
  await page.locator('#csvFile').setInputFiles({ name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.alloc(11 * 1024 * 1024, 'a') });
  await saw(page, /File is too large/);
});

test('settings are saved for daily audio, rest days, Bhakti weeks and the 17th morning, and show again', async ({ staff, stack, db }) => {
  const page = await open(staff, stack, 'globalConfig.html');
  const audio = page.getByLabel(/Default Meditation Audio 1/);
  await expect(audio).toHaveValue('https://youtu.be/e2eAudio001');
  await audio.fill('https://youtu.be/newAudio001');
  await page.getByLabel('Wednesday').check();
  await page.getByRole('button', { name: /Bhakti/ }).click();
  await page.locator('#bhakti1_url').fill('https://youtu.be/bhaktivid01');
  await page.locator('#bhakti1_start').fill('00:10:00');
  await page.locator('#bhakti1_end').fill('00:05:00');
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(page.locator('#alert')).toHaveText('Week 1 Bhakti video: End time must be greater than start time.');
  await page.locator('#bhakti1_end').fill('00:25:00');
  await page.getByRole('button', { name: /Shift Sequence \+1 Week/ }).click();
  await saw(page, /Current shift: \+1 week/);

  await page.locator('.config-tab-btn[data-tab="aanand"]').click();
  await page.getByLabel(/Intro Video/).fill('https://youtu.be/introvideo1');
  await page.getByLabel(/Monthly Bhakti Song/).fill('https://youtu.be/marchsong01');
  await page.getByLabel('Select Month:').fill('2031-04');
  await expect(page.getByLabel(/Monthly Bhakti Song/)).toHaveValue('');
  await page.getByLabel(/Clip 1/).fill('https://youtu.be/aprilclip01');
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await saw(page, /Configuration saved successfully/);
  await expect(page).toHaveURL(/satshrut\/index\.html/);

  const [c] = await db('SELECT * FROM satshrut_config');
  expect(c.default_audio1_youtube_id).toBe('newAudio001');
  expect(c.bhakti_offset).toBe(1);
  const parsed = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
  expect(parsed(c.no_session_days).sort()).toEqual([1, 3, 4]);
  expect(parsed(c.bhakti_videos)[0]).toMatchObject({ youtube_id: 'bhaktivid01', start_seconds: 600, end_seconds: 1500 });
  expect(parsed(c.seventeenth_config)).toMatchObject({
    fixed: { intro_youtube_id: 'introvideo1' },
    monthly: { '2031-03': { bhakti_youtube_id: 'marchsong01' }, '2031-04': { clip1_youtube_id: 'aprilclip01' } }
  });

  await page.getByRole('link', { name: /Configuration/ }).click();
  await expect(page.getByLabel(/Intro Video/)).toHaveValue('https://youtu.be/introvideo1'); // the last tab is remembered
  await page.getByLabel('Select Month:').fill('2031-04');
  await expect(page.getByLabel(/Clip 1/)).toHaveValue('https://youtu.be/aprilclip01');
});

test('bad links are refused, and settings that did not load cannot be saved over', async ({ staff, stack, db }) => {
  const page = await open(staff, stack, 'globalConfig.html');
  await expect(page.getByLabel(/Default Meditation Audio 1/)).toHaveValue(/e2eAudio001/);
  await page.getByLabel(/Default Meditation Audio 1/).fill('https://example.invalid/a');
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(page.locator('#alert')).toHaveText('Error: Invalid Audio 1 YouTube URL');
  await page.getByLabel(/Default Meditation Audio 1/).fill('https://youtu.be/e2eAudio001');
  await page.locator('.config-tab-btn[data-tab="aanand"]').click();
  await page.getByLabel(/Intro Video/).fill('https://example.invalid/a');
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(page.locator('#alert')).toContainText('Invalid Intro YouTube URL');

  await stack.control('POST /network', { mode: 'down', match: '/satshrut/config' });
  await page.reload();
  await expect(page.locator('#alert')).toContainText('Error loading configuration');
  await stack.control('POST /network', { mode: 'up' });
  await page.locator('.config-tab-btn[data-tab="daily"]').click();
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(page.locator('#alert')).toContainText('has not loaded yet');
  expect((await db('SELECT default_audio1_youtube_id AS a FROM satshrut_config'))[0].a).toBe('e2eAudio001');
});

// ── The player ──

const player = (page) => ({
  emit: (state) => page.evaluate((s) => yt.players['yt-player'].emit(s), state),
  playToEnd: async (at = 600) => {
    await page.evaluate((t) => { yt.players['yt-player'].emit(1); yt.players['yt-player'].at(t); }, at);
  },
  loaded: () => page.evaluate(() => yt.loads.at(-1)),
  rate: () => page.evaluate(() => yt.rate)
});

test('a day’s session plays video, meditation, video, meditation and says it is finished', async ({ staff, stack, db }) => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // the server picks the day
  await add(db, today, 'abcdefghij1', { start: 60, end: 360, notes: 'Part 7' });
  await db("UPDATE satshrut_sessions SET youtube2_video_id = 'abcdefghij2', video2_start_seconds = 10, video2_end_seconds = 130, playback_speed = 1.5");
  const page = await open(staff, stack, 'index.html', { youtube: true });
  await page.getByRole('link', { name: /Play Today's Session/ }).click();
  const yt = player(page);
  await expect(page.getByRole('heading', { name: /\(Part 7\)/ })).toBeVisible();
  await expect(page.locator('#chipVideoDur')).toHaveText('00:01:00–00:06:00 + 00:00:10–00:02:10 (1.5x / 1x)');
  // 300s at 1.5x + 120s = 5:20 of video, twice, plus two 10-minute audios
  await expect(page.locator('#chipTotal')).toHaveText('30:40');
  await page.getByRole('button', { name: /Begin Session/ }).click();

  await expect(page.locator('#phaseLabel')).toHaveText('Phase 1 — Video Playing');
  expect(await yt.loaded()).toEqual({ videoId: 'abcdefghij1', startSeconds: 60, endSeconds: 360 });
  expect(await yt.rate()).toBe(1.5);
  await yt.playToEnd(360);
  await expect.poll(yt.loaded).toMatchObject({ videoId: 'abcdefghij2', startSeconds: 10, endSeconds: 130 });
  expect(await yt.rate()).toBe(1);
  await yt.playToEnd(130);
  await expect(page.locator('#phaseLabel')).toHaveText('Phase 2 — Meditation Audio');
  expect(await yt.loaded()).toEqual({ videoId: 'e2eAudio001' });
  await yt.playToEnd();
  await expect(page.locator('#phaseLabel')).toHaveText('Phase 3 — Video Playing');
  await yt.emit(1);
  await yt.emit(0);
  await expect.poll(yt.loaded).toMatchObject({ videoId: 'abcdefghij2' });
  await yt.emit(1);
  await yt.emit(0);
  await expect(page.locator('#phaseLabel')).toHaveText('Phase 4 — Meditation Audio');
  expect(await yt.loaded()).toEqual({ videoId: 'e2eAudio002' });
  await yt.playToEnd();
  await expect(page.getByText('The Satshrut session has finished.')).toBeVisible();
  await page.getByRole('button', { name: /Start Again/ }).click();
  await expect(page.getByRole('heading', { name: /\(Part 7\)/ })).toBeVisible();
});

test('the running time counts a second video that starts at the beginning', async ({ staff, stack, db }) => {
  test.fail(true, 'known: a second video that starts at 00:00:00 is left out of the running time the player shows');
  await add(db, '2031-03-05', 'abcdefghij1', { end: 300 });
  await db("UPDATE satshrut_sessions SET youtube2_video_id = 'abcdefghij2', video2_start_seconds = 0, video2_end_seconds = 120");
  const page = await open(staff, stack, 'player.html?date=2031-03-05', { youtube: true });
  // 7 minutes of video twice, plus two 10-minute audios
  await expect(page.locator('#chipTotal')).toHaveText('34:00', { timeout: 4000 });
});

test('the player pauses, skips ten seconds within the session and jumps between phases', async ({ staff, stack, db }) => {
  await add(db, '2031-03-05', 'abcdefghij1', { start: 60, end: 360 });
  const page = await open(staff, stack, 'player.html?date=2031-03-05&play=true', { youtube: true });
  const yt = player(page);
  await expect(page.locator('#phaseLabel')).toBeVisible(); // the session has begun
  await yt.emit(1);
  await page.keyboard.press('k');
  await expect(page.locator('#pauseBadge')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.locator('#pauseBadge')).toBeHidden();
  await yt.emit(2);
  await expect(page.locator('#pauseBadge')).toBeVisible();
  await yt.emit(1);
  await expect(page.locator('#pauseBadge')).toBeHidden();

  await page.keyboard.press('ArrowLeft'); // cannot go before the chosen start
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('f');
  expect(await page.evaluate(() => window.yt.seeks)).toEqual([60, 70]);
  await expect(page.locator('#countdown')).toHaveText('00:04:50');

  await page.getByTitle('Click to jump to Phase 4').click();
  await expect(page.locator('#phaseLabel')).toHaveText('Phase 4 — Meditation Audio');
  await yt.playToEnd();
  await expect(page.getByText('The Satshrut session has finished.')).toBeVisible();
});

test('a stuck video is reloaded from just before where it stopped', async ({ staff, stack, db }) => {
  await add(db, '2031-03-05', 'abcdefghij1', { start: 60, end: 360 });
  const page = await staff('satshrutAdmin', null);
  await page.clock.install({ time: new Date('2031-03-05T10:00:00+05:30') });
  await page.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: YOUTUBE }));
  await page.goto(`${stack.panel}/admin/satshrut/player.html?date=2031-03-05&play=true`);
  await expect(page.locator('#phaseLabel')).toBeVisible();
  const yt = player(page);
  await page.evaluate(() => { const p = window.yt.players['yt-player']; p.emit(1); p.at(200); p.emit(3); });
  await page.clock.fastForward(13_000);
  await expect.poll(yt.loaded).toEqual({ videoId: 'abcdefghij1', startSeconds: 198, endSeconds: 360 });
});

test('a Monday plays just the Bhakti video', async ({ staff, stack, db }) => {
  const videos = [1, 2, 3, 4].map((n) => ({ youtube_id: `bhaktivid0${n}`, youtube_url: `https://youtu.be/bhaktivid0${n}`, start_seconds: 0, end_seconds: 300 }));
  await db('UPDATE satshrut_config SET bhakti_videos = ?, bhakti_offset = 0', [JSON.stringify(videos)]);
  const page = await open(staff, stack, 'player.html?date=2031-03-10', { youtube: true });
  await expect(page.locator('#chipVideoDur')).toHaveText('00:00:00 – 00:05:00');
  await expect(page.locator('#phase-1')).toBeHidden();
  await page.getByRole('button', { name: /Begin Session/ }).click();
  expect(await player(page).loaded()).toMatchObject({ videoId: 'bhaktivid01', endSeconds: 300 });
  await player(page).playToEnd(300);
  await expect(page.getByText('The Bhakti session has finished.')).toBeVisible();
});

test('the 17th morning plays its six steps, each clip twice', async ({ staff, stack, db }) => {
  const v = (id) => ({ youtube_id: id, youtube_url: `https://youtu.be/${id}` });
  const config = {
    fixed: { intro_youtube_id: 'introvideo1', pause1_youtube_id: 'pausevideo1', pause2_youtube_id: 'pausevideo2' },
    monthly: { '2031-03': { bhakti_youtube_id: 'marchsong01', clip1_youtube_id: v('marchclip01').youtube_id, clip2_youtube_id: 'marchclip02' } }
  };
  await db('UPDATE satshrut_config SET seventeenth_config = ?', [JSON.stringify(config)]);
  const page = await calendar(staff, stack, { youtube: true });
  await day(page, 17).getByText('🌅 17th Morning ▶').click();
  await expect(page.getByRole('heading', { name: /17th Morning Sadhana \(17 Mar 2031\)/ })).toBeVisible();
  const yt = player(page);
  const label = page.locator('#phaseLabel');
  const step = async (name, passes = 1) => {
    await expect(label).toHaveText(name);
    for (let i = 1; i <= passes; i++) {
      if (passes > 1) await expect(page.locator('#phaseDesc')).toHaveText(`Playing (Pass ${i} of ${passes})`);
      await yt.playToEnd();
    }
  };
  // 600s each, both clips twice
  await expect(page.locator('#chipVideoDur')).toHaveText('01:20:00 (80m)');
  await step('Step 1 — Intro');
  await step('Step 2 — Bhakti Song');
  await step('Step 3 — Clip 1 (2x)', 2);
  await step('Step 4 — 5-Min Pause 1');
  await step('Step 5 — Clip 2 (2x)', 2);
  await step('Step 6 — 5-Min Pause 2');
  await expect(page.getByText('The Aanand Tithi session has finished.')).toBeVisible();
});

test('the player says why there is nothing to play', async ({ staff, stack, db }) => {
  await add(db, '2031-03-05');
  await db('UPDATE satshrut_config SET default_audio1_youtube_id = NULL, default_audio2_youtube_id = NULL');
  const page = await open(staff, stack, 'player.html?date=2031-03-05');
  await expect(page.getByText('No meditation audio configured.')).toBeVisible();
  await page.goto(`${stack.panel}/admin/satshrut/player.html?date=2031-03-07`);
  await expect(page.getByText('No session scheduled for this date')).toBeVisible();
  await page.goto(`${stack.panel}/admin/satshrut/player.html?date=2031-03-17&slot=morning`);
  await expect(page.getByText('No 17th Morning session configured for this month')).toBeVisible();
  await stack.control('POST /network', { mode: 'down', match: '/satshrut/today' });
  await page.reload();
  await expect(page.getByText('Network error loading session.')).toBeVisible();
  await stack.control('POST /network', { mode: 'up' });
  await page.getByRole('link', { name: 'Manage Sessions' }).click();
  await expect(page).toHaveURL(/manageSessions/);
});

test('other staff cannot open or change Satshrut', async ({ staff, stack, api, db }) => {
  for (const [method, path] of [['GET', '/sessions'], ['POST', '/session'], ['PUT', '/config'], ['POST', '/session/shift'], ['DELETE', '/session/1']]) {
    const r = await api(method, `/admin/satshrut${path}`, method === 'GET' ? undefined : {}, 'roomAdmin');
    expect(r.status, `${method} ${path}`).toBe(401);
  }
  expect((await api('PATCH', '/admin/satshrut/session/999', {}, 'satshrutAdmin')).status).toBe(404);
  const page = await staff('roomAdmin', '/admin/satshrut/manageSessions.html');
  await saw(page, /not authorized/);
  await expect(page).not.toHaveURL(/satshrut/);
  expect(await rows(db)).toEqual([]);
});
