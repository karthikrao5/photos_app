import { defineConfig } from 'vitest/config';

// Integration tests against a real Postgres. Requires `pnpm db:up`.
export default defineConfig({
  test: {
    include: ['test/db/**/*.test.ts'],
    globalSetup: ['test/db/global-setup.ts'],
    fileParallelism: false,
  },
});
