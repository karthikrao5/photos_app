import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { backupRuns, serverActions } from '../db/schema.ts';
import type { Readable } from 'node:stream';
import { type BlobStore, keys } from '../storage/blob-store.ts';
import type { OriginalRef, OriginalStore } from '../storage/original-store.ts';
import { OVERDUE_AFTER_MS } from './health.ts';

/**
 * Protecting uploaded originals and raising backup problems (ADR-0012, D12.7; D11.2). The app
 * may hold the only copy of an upload, so after every database backup its originals are
 * checked or copied, and anything wrong becomes a server action until the next success.
 */
export type ProtectionMode = 'versioning' | 'copy' | 'external';
export type ProblemTopic = 'database' | 'originals';

/** Raises a backup problem, unless one about the same topic is already open. */
export async function raiseProblem(db: Db, topic: ProblemTopic, summary: string): Promise<boolean> {
  const r = await db.execute(
    sql`insert into server_actions (kind, summary, topic) values ('backup_problem', ${summary}, ${topic})
        on conflict (topic) where status = 'open' and topic is not null do nothing`,
  );
  return (r.rowCount ?? 0) > 0;
}

/** The next success resolves an open problem about the same topic. */
export async function resolveProblem(db: Db, topic: ProblemTopic): Promise<boolean> {
  const r = await db
    .update(serverActions)
    .set({ status: 'done', resolvedAt: new Date(), resolvedBy: 'resolved by a later success' })
    .where(and(eq(serverActions.topic, topic), eq(serverActions.status, 'open')))
    .returning({ id: serverActions.id });
  return r.length > 0;
}

const ORIGINAL_KEY = /^originals\/[0-9a-f-]{36}\/[0-9a-f]{2}\/([0-9a-f]{64})$/;

export interface CopyResult {
  copied: number;
  bytes: number;
  failed: { key: string; error: string }[];
}

/** Something originals can be listed and read from, by their backup key. */
export type OriginalsSource = Pick<BlobStore, 'list' | 'get'>;

/** Every upload the database refers to, one per original (per content in object storage). */
async function uploadRefs(db: Db, store: OriginalStore): Promise<OriginalRef[]> {
  const rows = await db.execute<{ library_id: string; content_hash: string; path: string }>(
    store.kind === 'folder'
      ? sql`select s.library_id, u.content_hash, u.path from uploads u join sources s on s.id = u.source_id`
      : sql`select distinct on (s.library_id, u.content_hash) s.library_id, u.content_hash, u.path
            from uploads u join sources s on s.id = u.source_id`,
  );
  return rows.rows.map((r) => ({
    libraryId: r.library_id,
    contentHash: r.content_hash,
    path: r.path,
  }));
}

/**
 * The originals in the originals folder, listed and read as if under their backup keys
 * (`originals/<library>/<hh>/<sha256>`), so `copyOriginals` backs them up like objects
 * (ADR-0014, D14.5). Same content at several paths is one backup object.
 */
export function folderOriginalsSource(db: Db, store: OriginalStore): OriginalsSource {
  const byKey = new Map<string, OriginalRef>();
  return {
    async *list() {
      for (const ref of await uploadRefs(db, store)) {
        const key = keys.original(ref.libraryId, ref.contentHash);
        if (byKey.has(key)) continue;
        const size = await store.size(ref);
        if (size === null) continue;
        byKey.set(key, ref);
        yield { key, size, lastModified: new Date(0) };
      }
    },
    async get(key: string): Promise<Readable> {
      const ref = byKey.get(key);
      if (!ref) throw new Error(`Not listed: ${key}`);
      return store.open(ref);
    },
  } as OriginalsSource;
}

/**
 * Copies originals the backup bucket doesn't have yet, under the same keys (`copy` mode). It
 * never deletes or replaces anything there; each copy is checked against the SHA-256 in its
 * key and its size. Incremental: a second run copies nothing.
 */
export async function copyOriginals(
  main: OriginalsSource,
  backup: BlobStore,
  opts: { concurrency?: number } = {},
): Promise<CopyResult> {
  const have = new Map<string, number>();
  for await (const o of backup.list('originals/')) have.set(o.key, o.size);
  const todo: { key: string; size: number }[] = [];
  for await (const o of main.list('originals/')) {
    if (have.get(o.key) !== o.size && ORIGINAL_KEY.test(o.key)) todo.push(o);
  }
  const result: CopyResult = { copied: 0, bytes: 0, failed: [] };
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const o = todo[next++]!;
      try {
        const expected = ORIGINAL_KEY.exec(o.key)![1]!;
        const hash = createHash('sha256');
        let size = 0;
        const tap = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            size += chunk.length;
            cb(null, chunk);
          },
        });
        const src = await main.get(o.key);
        src.on('error', (e) => tap.destroy(e));
        const stored = await backup.putIfAbsent(o.key, src.pipe(tap));
        if (stored === 'exists') {
          // There already, with another size: never replaced, so report it.
          const there = await backup.head(o.key);
          throw new Error(`already in the backup bucket with ${there?.size} bytes, not ${o.size}`);
        }
        const digest = hash.digest('hex');
        if (digest !== expected) throw new Error(`content doesn't match its SHA-256 (${digest})`);
        const there = await backup.head(o.key);
        if (there?.size !== size || size !== o.size) {
          throw new Error(`copied ${there?.size} bytes of ${o.size}`);
        }
        result.copied++;
        result.bytes += size;
      } catch (err) {
        result.failed.push({ key: o.key, error: (err as Error).message });
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  return result;
}

export interface ProtectionOutcome {
  status: 'verified' | 'copied' | 'external' | 'failed';
  detail: string;
  copied?: number;
  bytes?: number;
}

/** Checks or copies originals by the configured mode; raises or resolves the problem. */
export async function protectOriginals(
  db: Db,
  mode: ProtectionMode,
  main: BlobStore,
  backup: BlobStore,
  store?: OriginalStore,
): Promise<ProtectionOutcome> {
  let outcome: ProtectionOutcome;
  try {
    if (mode === 'external') {
      outcome = {
        status: 'external',
        detail: 'replication is handled outside the app; not verified',
      };
    } else if (mode === 'versioning') {
      const v = await main.versioning();
      outcome =
        v === 'Enabled'
          ? { status: 'verified', detail: `versioning is on for bucket ${main.bucket}` }
          : {
              status: 'failed',
              detail: `versioning is ${v === 'Off' ? 'off' : 'suspended'} on bucket ${main.bucket}: uploaded originals aren't protected`,
            };
    } else {
      const from = store?.kind === 'folder' ? folderOriginalsSource(db, store) : main;
      const r = await copyOriginals(from, backup);
      outcome = r.failed.length
        ? {
            status: 'failed',
            detail: `${r.failed.length} original(s) couldn't be copied to ${backup.bucket}: ${r.failed[0]!.key}: ${r.failed[0]!.error}`,
            copied: r.copied,
            bytes: r.bytes,
          }
        : {
            status: 'copied',
            detail: `${r.copied} new original(s) copied to ${backup.bucket}`,
            copied: r.copied,
            bytes: r.bytes,
          };
    }
  } catch (err) {
    outcome = { status: 'failed', detail: `checking originals failed: ${(err as Error).message}` };
  }
  if (outcome.status === 'failed')
    await raiseProblem(db, 'originals', `Uploaded originals: ${outcome.detail}`);
  else await resolveProblem(db, 'originals');
  return outcome;
}

/** Records how originals were protected on a backup run. */
export async function recordProtection(db: Db, runId: string, o: ProtectionOutcome) {
  await db
    .update(backupRuns)
    .set({
      protectionStatus: o.status,
      originalsCopied: o.copied ?? null,
      originalsBytes: o.bytes ?? null,
    })
    .where(eq(backupRuns.id, runId));
}

/** When originals were last protected (verified or copied), if ever. */
export async function lastProtectedAt(db: Db): Promise<Date | null> {
  const [r] = await db
    .select({ at: backupRuns.finishedAt })
    .from(backupRuns)
    .where(
      and(
        isNotNull(backupRuns.protectionStatus),
        sql`${backupRuns.protectionStatus} in ('verified', 'copied')`,
      ),
    )
    .orderBy(desc(backupRuns.startedAt))
    .limit(1);
  return r?.at ?? null;
}

/**
 * The hourly check: a last successful database backup more than 26 hours old raises a
 * problem (a failed run raises its own); with `versioning`, versioning found off raises one too.
 */
export async function checkBackups(
  db: Db,
  mode: ProtectionMode,
  main: BlobStore,
  now = new Date(),
): Promise<{ overdue: boolean; versioning?: string }> {
  const [last] = await db
    .select({ at: backupRuns.finishedAt })
    .from(backupRuns)
    .where(eq(backupRuns.status, 'succeeded'))
    .orderBy(desc(backupRuns.finishedAt))
    .limit(1);
  const overdue = !last?.at || now.getTime() - last.at.getTime() > OVERDUE_AFTER_MS;
  if (overdue && last?.at) {
    await raiseProblem(
      db,
      'database',
      `Database backup overdue: the last one finished ${last.at.toISOString()}`,
    );
  }
  if (mode !== 'versioning') return { overdue };
  let v: string;
  try {
    v = await main.versioning();
  } catch (err) {
    v = `unknown (${(err as Error).message})`;
  }
  if (v !== 'Enabled') {
    await raiseProblem(
      db,
      'originals',
      `Uploaded originals: versioning is ${v} on bucket ${main.bucket}: uploaded originals aren't protected`,
    );
  } else {
    await resolveProblem(db, 'originals');
  }
  return { overdue, versioning: v };
}

/**
 * After a restore: every uploaded original the database refers to must be in the original
 * store. Returns the ones that aren't, as `<library>/<path>`.
 */
export async function missingOriginals(db: Db, store: OriginalStore): Promise<string[]> {
  const refs = await uploadRefs(db, store);
  const missing: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (next < refs.length) {
        const ref = refs[next++]!;
        if ((await store.size(ref)) === null) missing.push(`${ref.libraryId}/${ref.path}`);
      }
    }),
  );
  return missing.sort();
}

/**
 * `restore --originals`: brings back every uploaded original the store lacks from the backup
 * bucket, checked against its SHA-256 before it's placed (ADR-0012 D12.7, ADR-0014 D14.5).
 */
export async function restoreOriginals(
  db: Db,
  store: OriginalStore,
  backup: BlobStore,
): Promise<CopyResult> {
  const result: CopyResult = { copied: 0, bytes: 0, failed: [] };
  for (const ref of await uploadRefs(db, store)) {
    if ((await store.size(ref)) !== null) continue;
    const key = keys.original(ref.libraryId, ref.contentHash);
    try {
      const r = await store.restore(ref, await backup.get(key));
      if (r === 'conflict') throw new Error('a different file is in its place');
      result.copied++;
      result.bytes += (await store.size(ref)) ?? 0;
    } catch (err) {
      result.failed.push({ key: `${ref.libraryId}/${ref.path}`, error: (err as Error).message });
    }
  }
  return result;
}
