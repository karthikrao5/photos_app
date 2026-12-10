import { existsSync } from 'node:fs';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import path from 'node:path';
import pg from 'pg';
import { createDb } from '../../src/db/client.ts';
import { loadConfig, storageSettings } from '../../src/config.ts';
import { ensureAppRole } from '../../src/db/roles.ts';
import { initBuckets } from '../../src/storage/blob-store.ts';
import {
  APP_ROLE,
  APP_ROLE_PASSWORD,
  OTHER_LIBRARY_ID,
  TEST_ACCOUNT_ID,
  TEST_LIBRARY_ID,
} from './ids.ts';

/**
 * Creates (if needed) and migrates a dedicated test database next to the one in
 * DATABASE_URL (the dev Postgres from `pnpm db:up`), and exposes it as TEST_DATABASE_URL.
 *
 * Tests connect as the table owner, which row-level security doesn't apply to. Two libraries
 * exist with TEST_ACCOUNT_ID as their admin, and the database's default library and account
 * are TEST_LIBRARY_ID and TEST_ACCOUNT_ID, so tests that write rows without a scope land there. test/db/isolation.test.ts connects as the app role
 * (APP_TEST_DATABASE_URL), which RLS does apply to.
 */
export default async function setup({
  provide,
}: {
  provide: (k: 'testDatabaseUrl' | 'appTestDatabaseUrl' | 'testS3', v: string) => void;
}) {
  for (const f of ['.env.local', '.env.development']) {
    if (!process.env.DATABASE_ADMIN_URL && existsSync(f)) process.loadEnvFile(f);
  }
  // The owner connection: it creates the test database and the app role.
  const base = process.env.DATABASE_ADMIN_URL;
  if (!base) {
    throw new Error('DATABASE_ADMIN_URL is not set: run `pnpm db:up` and use `pnpm test:db`.');
  }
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
  await ensureAppRole(db, { role: APP_ROLE, password: APP_ROLE_PASSWORD });
  await pool.query(
    `insert into accounts (id, email) values ($1, 'test-admin@example.com')
     on conflict (id) do nothing`,
    [TEST_ACCOUNT_ID],
  );
  await pool.query(
    `insert into libraries (id, name, status, approved_at, created_by_account_id) values
       ($1, 'Test library', 'approved', now(), $3), ($2, 'Other library', 'approved', now(), $3)
     on conflict (id) do nothing`,
    [TEST_LIBRARY_ID, OTHER_LIBRARY_ID, TEST_ACCOUNT_ID],
  );
  await pool.query(
    `insert into memberships (library_id, account_id, role) values ($1, $3, 'admin'), ($2, $3, 'admin')
     on conflict do nothing`,
    [TEST_LIBRARY_ID, OTHER_LIBRARY_ID, TEST_ACCOUNT_ID],
  );
  // Every approved library has an upload source (ADR-0012, D12.1); folder sources are made by
  // the library fixture, under a temporary photos root.
  await pool.query(
    `insert into sources (library_id, kind, name) values ($1, 'upload', 'Uploads'), ($2, 'upload', 'Uploads')
     on conflict do nothing`,
    [TEST_LIBRARY_ID, OTHER_LIBRARY_ID],
  );
  await pool.query(`alter database "${testDb}" set app.library_id to '${TEST_LIBRARY_ID}'`);
  await pool.query(`alter database "${testDb}" set app.account_id to '${TEST_ACCOUNT_ID}'`);
  // ...but the app role, like in production, starts with no library or account: only a scope
  // (src/db/scope.ts) gives it one.
  await pool.query(`alter role "${APP_ROLE}" in database "${testDb}" set app.library_id to ''`);
  await pool.query(`alter role "${APP_ROLE}" in database "${testDb}" set app.account_id to ''`);
  await pool.end();
  provide('testDatabaseUrl', url.toString());
  const appUrl = new URL(url);
  appUrl.username = APP_ROLE;
  appUrl.password = APP_ROLE_PASSWORD;
  provide('appTestDatabaseUrl', appUrl.toString());

  // Object storage: the dev SeaweedFS from `pnpm db:up`, in test buckets.
  const s3 = { ...storageSettings(loadConfig(process.env)), bucket: 'photos-test' };
  const backups = { ...s3, bucket: 'photos-test-backups' };
  try {
    await initBuckets(s3, backups);
  } catch (err) {
    throw new Error(`Cannot reach object storage (run \`pnpm db:up\`): ${(err as Error).message}`);
  }
  provide('testS3', JSON.stringify({ main: s3, backups }));
}

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
    appTestDatabaseUrl: string;
    /** JSON: { main, backups } S3 settings for the test buckets. */
    testS3: string;
  }
}
