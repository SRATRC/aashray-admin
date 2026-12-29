import { defineConfig, devices } from '@playwright/test';
import { OUT } from './backend.mjs';

const onGitHub = !!process.env.CI;
// E2E_SLOW=5 plays a slow office computer with a slow connection. Useful to find tests that only pass on a quick one.
const slow = Number(process.env.E2E_SLOW || 1) > 1 ? 3 : 1;

export default defineConfig({
  testDir: 'tests',
  outputDir: `${OUT}/results`,
  fullyParallel: true,
  forbidOnly: onGitHub,
  // GitHub's machines have 4 cores; each worker also runs its own backend and database.
  workers: onGitHub ? 4 : 6,
  // A test that fails and then passes is reported as flaky, never as a plain pass.
  retries: 1,
  timeout: 45_000 * slow,
  globalTimeout: 25 * 60_000 * slow, // a Mac that goes to sleep must not leave a run hanging
  expect: { timeout: 8_000 * slow },
  reporter: [
    [onGitHub ? 'dot' : 'list'],
    ['json', { outputFile: `${OUT}/results.json` }],
    ['html', { outputFolder: `${OUT}/report`, open: 'never' }],
    ['./summary.mjs']
  ],
  globalSetup: './global-setup.mjs',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1366, height: 900 },
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    actionTimeout: 8_000 * slow,
    navigationTimeout: 15_000 * slow,
    trace: 'retain-on-first-failure',
    screenshot: 'only-on-failure'
  }
});
