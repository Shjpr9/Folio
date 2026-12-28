import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:1420', viewport: { width: 1280, height: 860 },
    channel: 'chrome', headless: true },
  webServer: {
    command: process.env.FOLIO_TEST_BUILT ? 'npm exec -- vite preview --host 127.0.0.1 --port 1420 --strictPort' : 'npm run dev',
    url: 'http://127.0.0.1:1420',
    reuseExistingServer: !process.env.CI && !process.env.FOLIO_TEST_BUILT,
  },
});
