import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Unit tests: no database. Postgres-backed tests live in test/db (pnpm test:db).
  test: { include: ['test/**/*.test.ts'], exclude: ['test/db/**'] },
});
