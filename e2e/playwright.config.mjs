import { defineConfig, devices } from '@playwright/test';
import { OUT } from './backend.mjs';

const onGitHub = !!process.env.CI;

export default defineConfig({
  testDir: 'tests',
  outputDir: `${OUT}/results`,
  fullyParallel: true,
  forbidOnly: onGitHub,
  // GitHub's machines have 4 cores; each worker also runs its own backend and database.
  workers: onGitHub ? 4 : 6,
  // A test that fails and then passes is reported as flaky, never as a plain pass.
  retries: 1,
  timeout: 45_000,
  globalTimeout: 25 * 60_000, // a Mac that goes to sleep must not leave a run hanging
  expect: { timeout: 8_000 },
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
    actionTimeout: 8_000,
    navigationTimeout: 15_000,
    trace: 'retain-on-first-failure',
    screenshot: 'only-on-failure'
  }
});
