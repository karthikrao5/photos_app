import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { PassThrough, Transform } from 'node:stream';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { adminDatabaseUrl, type Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { backupRuns } from '../db/schema.ts';
import { type BlobStore, keys } from '../storage/blob-store.ts';
import { backupFileName, parseBackupFile } from './files.ts';
import { pgDump, pgRestore } from './pg.ts';
import { selectForDeletion } from './retention.ts';
import { raiseProblem, resolveProblem } from './protection.ts';

type BackupConfig = Pick<Config, 'DATABASE_ADMIN_URL' | 'BACKUP_RETENTION_DAYS' | 'PG_BIN_DIR'>;
export type BackupTrigger = 'scheduled' | 'manual' | 'initial';

/**
 * One backup (ADR-0012, D12.7): pg_dump streamed into the backup bucket as `db/<name>` while
 * hashing, then retention. The object only appears once the upload completes, so a failed run
 * leaves nothing behind. Every attempt is recorded in backup_runs.
 */
export async function runBackup(
  db: Db,
  config: BackupConfig,
  backups: BlobStore,
  trigger: BackupTrigger,
) {
  const started = new Date();
  const fileName = backupFileName(started);
  const [run] = await db
    .insert(backupRuns)
    .values({ trigger, startedAt: started, fileName })
    .returning();

  try {
    const hash = createHash('sha256');
    let size = 0;
    const tap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    const body = new PassThrough();
    tap.pipe(body);
    const [, stored] = await Promise.all([
      // A failed dump aborts the upload, so no partial dump is stored.
      pgDump(adminDatabaseUrl(config), config.PG_BIN_DIR, tap).catch((err) => {
        body.destroy(err as Error);
        throw err;
      }),
      backups.putIfAbsent(keys.backup(fileName), body, {
        contentType: 'application/octet-stream',
      }),
    ]);
    if (stored === 'exists') throw new Error(`A backup named ${fileName} already exists`);
    if (size === 0) throw new Error('pg_dump produced no output');

    const [done] = await db
      .update(backupRuns)
      .set({
        status: 'succeeded',
        finishedAt: new Date(),
        sizeBytes: size,
        sha256: hash.digest('hex'),
      })
      .where(eq(backupRuns.id, run!.id))
      .returning();
    const pruned = await applyRetention(db, config, backups);
    await resolveProblem(db, 'database');
    return { run: done!, pruned };
  } catch (err) {
    const [failed] = await db
      .update(backupRuns)
      .set({ status: 'failed', finishedAt: new Date(), error: describe(err) })
      .where(eq(backupRuns.id, run!.id))
      .returning();
    await raiseProblem(db, 'database', `Database backup failed: ${failed!.error}`);
    return { run: failed!, pruned: [] as string[] };
  }
}

function describe(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { name?: string };
  if (e.code === 'ENOENT' && e.path) return `Backup tool not found: ${e.path}`;
  if (e.name === 'NoSuchBucket') return 'The backup bucket does not exist (run cli storage:init)';
  return e.message ?? String(err);
}

/** Deletes dumps older than the retention period from the backup bucket; nothing else. */
export async function applyRetention(
  db: Db,
  config: BackupConfig,
  backups: BlobStore,
  now = new Date(),
): Promise<string[]> {
  const files = [];
  for await (const o of backups.list('db/')) {
    const f = parseBackupFile(o.key.slice('db/'.length));
    if (f) files.push(f);
  }
  const doomed = selectForDeletion(files, now, config.BACKUP_RETENTION_DAYS);
  for (const f of doomed) await backups.remove(keys.backup(f.name));
  const names = doomed.filter((f) => !f.partial).map((f) => f.name);
  if (names.length) {
    await db.update(backupRuns).set({ prunedAt: now }).where(inArray(backupRuns.fileName, names));
  }
  return doomed.map((f) => f.name);
}

export async function failInterruptedRuns(
  db: Db,
  olderThan = new Date(Date.now() - 60 * 60 * 1000),
) {
  await db
    .update(backupRuns)
    .set({ status: 'failed', finishedAt: sql`now()`, error: 'Interrupted (worker stopped)' })
    .where(and(eq(backupRuns.status, 'running'), lt(backupRuns.startedAt, olderThan)));
}

export async function listRuns(db: Db, limit = 50) {
  return db.select().from(backupRuns).orderBy(desc(backupRuns.startedAt)).limit(limit);
}

export async function hasAnySuccessfulBackup(db: Db): Promise<boolean> {
  const rows = await db
    .select({ id: backupRuns.id })
    .from(backupRuns)
    .where(eq(backupRuns.status, 'succeeded'))
    .limit(1);
  return rows.length > 0;
}

/**
 * Tables that hold instance state rather than library data, ignored by the emptiness check;
 * `places` is the GeoNames data the migrate step loads (D16.3).
 */
const INSTANCE_TABLES = new Set(['app_meta', 'backup_runs', 'sessions', 'places']);

/** True when no library data exists yet (a fresh install), so a restore can't destroy work. */
export async function isLibraryEmpty(db: Db): Promise<boolean> {
  const tables = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  for (const { table_name } of tables.rows) {
    if (INSTANCE_TABLES.has(table_name)) continue;
    const r = await db.execute<{ e: boolean }>(
      sql`select exists(select 1 from ${sql.identifier(table_name)}) as e`,
    );
    if (r.rows[0]?.e) return false;
  }
  return true;
}

/**
 * Restores a backup over the database (D7.1): a dump name in the backup bucket
 * (`photos-<time>.dump`), or a path to a dump file. Run migrations afterwards.
 */
export async function restoreBackup(
  config: Pick<Config, 'DATABASE_ADMIN_URL' | 'PG_BIN_DIR'>,
  backups: BlobStore,
  name: string,
) {
  let input;
  const bare = name.startsWith('db/') ? name.slice(3) : name;
  if (parseBackupFile(bare) && !bare.endsWith('.partial')) {
    if (!(await backups.head(keys.backup(bare)))) {
      throw new Error(`No backup named ${bare} in bucket ${backups.bucket}`);
    }
    input = await backups.get(keys.backup(bare));
  } else {
    const info = await stat(name).catch(() => null);
    if (!info?.isFile() || info.size === 0) throw new Error(`Not a backup: ${name}`);
    input = createReadStream(name);
  }
  await pgRestore(adminDatabaseUrl(config), config.PG_BIN_DIR, input);
}

/**
 * After a restore, forget generated images: their files aren't in the backup (D7.2), so rows
 * saying "ready" would point at nothing on a fresh install. The next scan regenerates them.
 * (Backups leave this table out; this covers any that include it.)
 */
export async function forgetGeneratedImages(db: Db): Promise<void> {
  await db.execute(sql`delete from derivatives`);
}
