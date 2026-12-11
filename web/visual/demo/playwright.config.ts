import { defineConfig } from '@playwright/test';

const port = Number(process.env.VISUAL_PORT ?? 4781);

/**
 * Product demo clips: the real app against the screenshot fixtures, recorded as video.
 * Not a test gate; see README.md beside this file.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.demo.ts',
  outputDir: '../dist/demo-clips',
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    timezoneId: 'UTC',
    locale: 'en-GB',
    colorScheme: 'dark',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    video: { mode: 'on', size: { width: 1440, height: 900 } },
  },
  projects: [{ name: 'scarab', use: { skin: 'scarab' } }],
  webServer: {
    command: `node serve.mjs`,
    cwd: '..',
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    env: { VISUAL_PORT: String(port) },
  },
});
