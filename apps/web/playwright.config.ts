import { defineConfig, devices } from '@playwright/test';
import { STATE_FILE } from './e2e/global-setup';

/**
 * End-to-end tests against a running stack (the smoke stack, or `pnpm dev`):
 *   E2E_BASE_URL=http://localhost:18080 E2E_PASSWORD=... pnpm --filter @photos/web e2e
 * The stack must already have an owner and a scanned library (see scripts/smoke.d).
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: 0,
  // Tests edit the same library; run them one at a time.
  workers: 1,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    storageState: STATE_FILE,
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  outputDir: process.env.E2E_OUTPUT_DIR ?? 'test-results',
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /mobile/ },
    // 100k checks: only with E2E_PERF=1, after seed:perf (SMOKE_PERF=1 scripts/smoke.sh).
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile/ },
  ],
});
