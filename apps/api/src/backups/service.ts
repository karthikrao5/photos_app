import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readdir, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { adminDatabaseUrl, type Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { backupRuns } from '../db/schema.ts';
import { backupFileName, parseBackupFile } from './files.ts';
import { pgDump, pgRestore } from './pg.ts';
import { selectForDeletion } from './retention.ts';

type BackupConfig = Pick<
  Config,
  'DATABASE_ADMIN_URL' | 'BACKUP_DIR' | 'BACKUP_RETENTION_DAYS' | 'PG_BIN_DIR'
>;
export type BackupTrigger = 'scheduled' | 'manual' | 'initial';

async function fsyncPath(p: string, flags = 'r') {
  const fh = await open(p, flags);
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * One backup: pg_dump streamed to `<name>.partial` while hashing, fsync, rename into place,
 * then apply retention. Every attempt is recorded in backup_runs.
 */
export async function runBackup(db: Db, config: BackupConfig, trigger: BackupTrigger) {
  const started = new Date();
  const fileName = backupFileName(started);
  const [run] = await db
    .insert(backupRuns)
    .values({ trigger, startedAt: started, fileName })
    .returning();
  const finalPath = path.join(config.BACKUP_DIR, fileName);
  const partialPath = `${finalPath}.partial`;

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
    const out = createWriteStream(partialPath, { flags: 'wx' });
    await Promise.all([
      pgDump(adminDatabaseUrl(config), config.PG_BIN_DIR, tap),
      new Promise<void>((resolve, reject) => {
        tap.pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
        tap.on('error', reject);
      }),
    ]);
    if (size === 0) throw new Error('pg_dump produced no output');
    await fsyncPath(partialPath, 'r+');
    await rename(partialPath, finalPath);
    await fsyncPath(config.BACKUP_DIR);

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
    const pruned = await applyRetention(db, config);
    return { run: done!, pruned };
  } catch (err) {
    await unlink(partialPath).catch(() => {});
    const [failed] = await db
      .update(backupRuns)
      .set({ status: 'failed', finishedAt: new Date(), error: describe(err) })
      .where(eq(backupRuns.id, run!.id))
      .returning();
    return { run: failed!, pruned: [] as string[] };
  }
}

function describe(err: unknown): string {
  const e = err as NodeJS.ErrnoException;
  if (e.code === 'ENOENT' && e.path) return `Backup folder or tool not found: ${e.path}`;
  if (e.code === 'EACCES' || e.code === 'EROFS')
    return `Backup folder is not writable: ${e.path ?? ''}`;
  return e.message ?? String(err);
}

export async function applyRetention(
  db: Db,
  config: BackupConfig,
  now = new Date(),
): Promise<string[]> {
  const files = (await readdir(config.BACKUP_DIR)).map(parseBackupFile).filter((f) => f !== null);
  const doomed = selectForDeletion(files, now, config.BACKUP_RETENTION_DAYS);
  for (const f of doomed) await unlink(path.join(config.BACKUP_DIR, f.name));
  const names = doomed.filter((f) => !f.partial).map((f) => f.name);
  if (names.length) {
    await db.update(backupRuns).set({ prunedAt: now }).where(inArray(backupRuns.fileName, names));
  }
  return doomed.map((f) => f.name);
}

/** A worker that died mid-backup leaves a 'running' row; close it out on startup. */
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

/** Tables that hold instance state rather than library data; ignored by the emptiness check. */
const INSTANCE_TABLES = new Set(['app_meta', 'backup_runs', 'sessions']);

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

/** Restores a backup file over the database (D7.1). Run migrations afterwards. */
export async function restoreBackup(
  config: Pick<Config, 'DATABASE_ADMIN_URL' | 'PG_BIN_DIR'>,
  file: string,
) {
  const info = await stat(file);
  if (!info.isFile() || info.size === 0) throw new Error(`Not a backup file: ${file}`);
  await pgRestore(adminDatabaseUrl(config), config.PG_BIN_DIR, createReadStream(file));
}

/**
 * After a restore, forget generated images: their files aren't in the backup (D7.2), so rows
 * saying "ready" would point at nothing on a fresh install. The next scan regenerates them.
 * (Backups leave this table out; this covers any that include it.)
 */
export async function forgetGeneratedImages(db: Db): Promise<void> {
  await db.execute(sql`delete from derivatives`);
}
