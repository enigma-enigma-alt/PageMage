import { defineConfig } from '@playwright/test';

// Smoke tests drive the real UI (Vite build of the frontend) with PageMage's
// in-memory backend, so open → edit → save → reopen can run without the
// native shell. Native-only features (redaction, encryption, system fonts)
// are covered by the Rust unit tests.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: 'http://localhost:1420',
    channel: process.env.PW_CHANNEL ?? 'msedge',
    viewport: { width: 1280, height: 860 },
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:1420',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
