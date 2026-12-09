import { existsSync } from 'node:fs';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import path from 'node:path';
import pg from 'pg';
import { createDb } from '../../src/db/client.ts';

/**
 * Creates (if needed) and migrates a dedicated test database next to the one in
 * DATABASE_URL (the dev Postgres from `pnpm db:up`), and exposes it as TEST_DATABASE_URL.
 */
export default async function setup({
  provide,
}: {
  provide: (k: 'testDatabaseUrl', v: string) => void;
}) {
  for (const f of ['.env.local', '.env.development']) {
    if (!process.env.DATABASE_URL && existsSync(f)) process.loadEnvFile(f);
  }
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is not set: run `pnpm db:up` and use `pnpm test:db`.');
  const url = new URL(base);
  const testDb = `${url.pathname.slice(1)}_test`;

  const admin = new pg.Client({ connectionString: base });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(
      `Cannot reach Postgres at ${url.host} (run \`pnpm db:up\`): ${(err as Error).message}`,
    );
  }
  const exists = await admin.query('select 1 from pg_database where datname = $1', [testDb]);
  if (exists.rowCount === 0) await admin.query(`create database "${testDb}"`);
  await admin.end();

  url.pathname = `/${testDb}`;
  const { db, pool } = createDb(url.toString());
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, '../../drizzle') });
  await pool.end();
  provide('testDatabaseUrl', url.toString());
}

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
  }
}
