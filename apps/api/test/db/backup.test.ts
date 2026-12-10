import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TEST_ACCOUNT_ID } from './ids.ts';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { backupFileName } from '../../src/backups/files.ts';
import {
  failInterruptedRuns,
  isLibraryEmpty,
  restoreBackup,
  runBackup,
} from '../../src/backups/service.ts';
import { createDb } from '../../src/db/client.ts';
import { backupRuns } from '../../src/db/schema.ts';

/** Real pg_dump/pg_restore from PATH, else the dev-container wrappers next to this file. */
function pgBinDir(): string {
  if (process.env.PG_BIN_DIR !== undefined) return process.env.PG_BIN_DIR;
  try {
    execFileSync('pg_dump', ['--version'], { stdio: 'ignore' });
    return '';
  } catch {
    return path.resolve(import.meta.dirname, 'pg-bin');
  }
}

const DATABASE_URL = inject('testDatabaseUrl');
const PG_BIN_DIR = pgBinDir();
const { db, pool } = createDb(DATABASE_URL);
let backupDir: string;

beforeEach(async () => {
  await db.execute(sql`truncate sessions, app_meta, backup_runs, derivatives`);
  backupDir = await mkdtemp(path.join(os.tmpdir(), 'photos-backups-'));
});
afterAll(async () => {
  await pool.end();
});

const config = () => ({
  DATABASE_ADMIN_URL: DATABASE_URL,
  BACKUP_DIR: backupDir,
  BACKUP_RETENTION_DAYS: 14,
  PG_BIN_DIR,
});

/** Fingerprint of a table's contents, for comparing a restore with its source. */
async function fingerprint(target: typeof db, table: string) {
  const r = await target.execute<{ n: string; h: string | null }>(
    sql`select count(*)::text as n, md5(string_agg(t::text, '|' order by t::text)) as h
        from ${sql.identifier(table)} t`,
  );
  return r.rows[0];
}

describe('backup and restore (Postgres)', () => {
  it('writes a checksummed dump that restores onto a fresh database (D7.1)', async () => {
    await db.execute(
      sql`insert into identities (issuer, subject, account_id) values ('https://idp.test/', 'backup-test', ${TEST_ACCOUNT_ID}) on conflict do nothing`,
    );
    await db.execute(
      sql`insert into sessions (token_hash, kind, account_id, expires_at) values ('abc', 'account', ${TEST_ACCOUNT_ID}, now() + interval '1 day')`,
    );
    await db.execute(sql`insert into app_meta (key, value) values ('k', '{"v": 1}')`);
    // A generated image's record: its file lives in /data, outside the backup (D7.2).
    await db.execute(
      sql`insert into derivatives (content_hash, kind, status) values (repeat('a', 64), 'thumb', 'ready')`,
    );

    const { run } = await runBackup(db, config(), 'manual');
    expect(run.status, run.error ?? '').toBe('succeeded');
    const file = path.join(backupDir, run.fileName!);
    const bytes = await readFile(file);
    expect(run.sizeBytes).toBe(bytes.length);
    expect(run.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect((await readdir(backupDir)).filter((f) => f.endsWith('.partial'))).toEqual([]);

    // Restore onto a brand-new database, as on a fresh install.
    const target = new URL(DATABASE_URL);
    const restoreDb = `${target.pathname.slice(1)}_restore`;
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    await admin.query(`drop database if exists "${restoreDb}"`);
    await admin.query(`create database "${restoreDb}"`);
    await admin.end();
    target.pathname = `/${restoreDb}`;

    const restored = createDb(target.toString());
    try {
      await migrate(restored.db, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../drizzle'),
      });
      expect(await isLibraryEmpty(restored.db)).toBe(true);
      await restoreBackup({ DATABASE_ADMIN_URL: target.toString(), PG_BIN_DIR }, file);
      await migrate(restored.db, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../drizzle'),
      });

      for (const table of ['accounts', 'identities', 'memberships', 'sessions', 'app_meta']) {
        expect(await fingerprint(restored.db, table), table).toEqual(await fingerprint(db, table));
      }
      expect(await isLibraryEmpty(restored.db)).toBe(false);
      // Not restored: "ready" rows would point at images a fresh install doesn't have, and
      // scans only queue images with no row, so thumbnails would never come back.
      expect((await fingerprint(restored.db, 'derivatives'))!.n).toBe('0');
    } finally {
      await restored.pool.end();
    }
  });

  it('records a failure and leaves no partial file when the folder is missing', async () => {
    const { run } = await runBackup(
      db,
      { ...config(), BACKUP_DIR: path.join(backupDir, 'nope') },
      'scheduled',
    );
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/not found|ENOENT/);
    expect(await readdir(backupDir)).toEqual([]);
  });

  it('applies retention after a successful backup, leaving foreign files alone', async () => {
    const start = Date.now();
    const old = (d: number) => backupFileName(new Date(start - d * 24 * 60 * 60 * 1000));
    for (const d of [20, 30, 40, 50]) await writeFile(path.join(backupDir, old(d)), 'x');
    await writeFile(path.join(backupDir, 'my-notes.txt'), 'keep me');

    const { run, pruned } = await runBackup(db, config(), 'scheduled');
    expect(run.status, run.error ?? '').toBe('succeeded');
    // Newest 3 kept (today's plus 20 and 30 days old); 40 and 50 are past the window.
    expect(pruned.sort()).toEqual([old(40), old(50)].sort());
    expect(existsSync(path.join(backupDir, 'my-notes.txt'))).toBe(true);
  });

  it('closes out runs interrupted by a worker crash', async () => {
    await db
      .insert(backupRuns)
      .values({ trigger: 'scheduled', startedAt: new Date(Date.now() - 2 * 3600_000) });
    await failInterruptedRuns(db);
    const [row] = await db.select().from(backupRuns);
    expect(row).toMatchObject({ status: 'failed', error: 'Interrupted (worker stopped)' });
  });
});

afterAll(async () => {
  if (backupDir) await rm(backupDir, { recursive: true, force: true });
});
