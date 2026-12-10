import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  extractedMetadata,
  fileEvents,
  files,
  folders,
  items,
  scanEntries,
  scanRuns,
} from '../db/schema.ts';
import { refreshEffective } from './effective.ts';
import { refreshSearchText } from './search-index.ts';
import { EMPTY_EXTRACTED, type Extracted, type MetadataReader } from './extract.ts';
import { classifyByName, type ImageFormat, sniffFormat } from './formats.ts';
import { isSkippedName, type Source } from './source.ts';

/**
 * Manual, resumable scan of the photos folder (ADR-0002, D2.3–D2.4).
 *
 * Phases, each recorded in scan_runs.phase so a paused or crashed scan picks up where it stopped:
 *   check     – the folder must be readable; an empty folder with known files aborts (safety)
 *   discover  – walk the tree into scan_entries and rebuild folders
 *   hash      – SHA-256 + EXIF for new/changed entries (unchanged path+size+mtime are skipped)
 *   reconcile – apply the D2.4 table: new / changed in place / moved / duplicate / missing
 * Thumbnails are queued afterwards and generated independently of the scan.
 */

export interface ScanDeps {
  db: Db;
  source: Source;
  metadata: MetadataReader;
  defaultZone: string;
  concurrency: number;
  /** Called once reconcile finishes, to queue thumbnail generation. */
  onReconciled?: () => Promise<void>;
  /** Test hook: runs after each hash batch is saved. */
  afterHashBatch?: () => Promise<void>;
  log?: (msg: string) => void;
}

export type ScanCounters = {
  ignored?: { video?: number; raw?: number; other?: number };
  new?: number;
  changed?: number;
  moved?: number;
  reappeared?: number;
  duplicate?: number;
  missing?: number;
};

class ScanStopped extends Error {}
export class ScanAborted extends Error {}

const HASH_BATCH = 200;
const RECONCILE_BATCH = 500;

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);

async function mapLimit<T, R>(input: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(input.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, input.length) }, async () => {
    while (next < input.length) {
      const i = next++;
      out[i] = await fn(input[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function runScan(deps: ScanDeps, runId: string): Promise<void> {
  const { db } = deps;
  const log = deps.log ?? (() => {});
  const [initial] = await db.select().from(scanRuns).where(eq(scanRuns.id, runId));
  if (!initial || ['completed', 'failed', 'cancelled'].includes(initial.status)) return;
  if (initial.status === 'paused') return;

  await db
    .update(scanRuns)
    .set({ status: 'running', startedAt: initial.startedAt ?? new Date() })
    .where(eq(scanRuns.id, runId));

  /** Honors pause/cancel requests between units of work. */
  const checkpoint = async () => {
    const [r] = await db
      .select({ pause: scanRuns.pauseRequested, cancel: scanRuns.cancelRequested })
      .from(scanRuns)
      .where(eq(scanRuns.id, runId));
    if (r?.cancel) {
      await db
        .update(scanRuns)
        .set({ status: 'cancelled', finishedAt: new Date(), cancelRequested: false })
        .where(eq(scanRuns.id, runId));
      throw new ScanStopped();
    }
    if (r?.pause) {
      await db
        .update(scanRuns)
        .set({ status: 'paused', pauseRequested: false })
        .where(eq(scanRuns.id, runId));
      throw new ScanStopped();
    }
  };
  const setPhase = (phase: 'discover' | 'hash' | 'reconcile' | 'done') =>
    db.update(scanRuns).set({ phase }).where(eq(scanRuns.id, runId));

  try {
    let phase = initial.phase;
    if (phase === 'check') {
      await checkSource(deps);
      await setPhase((phase = 'discover'));
    }
    if (phase === 'discover') {
      await discover(deps, runId, checkpoint);
      await setPhase((phase = 'hash'));
    }
    if (phase === 'hash') {
      await hashEntries(deps, runId, checkpoint);
      await setPhase((phase = 'reconcile'));
    }
    if (phase === 'reconcile') {
      await reconcile(deps, runId, checkpoint);
      await setPhase('done');
    }
    await db
      .update(scanRuns)
      .set({ status: 'completed', finishedAt: new Date() })
      .where(eq(scanRuns.id, runId));
    // Staging rows aren't needed once the scan is done.
    await db.delete(scanEntries).where(eq(scanEntries.runId, runId));
    log(`scan ${runId} completed`);
    await deps.onReconciled?.();
  } catch (err) {
    if (err instanceof ScanStopped) return;
    await db
      .update(scanRuns)
      .set({
        status: 'failed',
        finishedAt: new Date(),
        error: (err as Error).message.slice(0, 1000),
      })
      .where(eq(scanRuns.id, runId));
    if (!(err instanceof ScanAborted)) throw err;
  }
}

// --- check ----------------------------------------------------------------------------------

async function checkSource({ db, source }: ScanDeps) {
  if (!(await source.isAvailable())) {
    throw new ScanAborted(
      'The photos folder is unavailable (not mounted or not readable). Nothing was changed.',
    );
  }
  let visible = 0;
  for await (const e of source.list('')) {
    if (!isSkippedName(e.name)) {
      visible++;
      break;
    }
  }
  if (visible === 0) {
    const [known] = await db.select({ n: sql<number>`count(*)::int` }).from(files);
    if ((known?.n ?? 0) > 0) {
      // An unmounted share often looks like an empty folder. Marking everything missing would
      // bury the library in false alarms, so refuse instead.
      throw new ScanAborted(
        'The photos folder is empty but the library has files. Is the share mounted? Nothing was changed.',
      );
    }
  }
}

// --- discover -------------------------------------------------------------------------------

async function discover(deps: ScanDeps, runId: string, checkpoint: () => Promise<void>) {
  const { db, source } = deps;
  const ignored = { video: 0, raw: 0, other: 0 };
  let buffer: { runId: string; path: string; size: number; mtimeMs: number }[] = [];
  const flush = async () => {
    if (!buffer.length) return;
    await db.insert(scanEntries).values(buffer).onConflictDoNothing();
    buffer = [];
  };

  const walk = async (rel: string, parentId: string | null, depth: number) => {
    const [folder] = await db
      .insert(folders)
      .values({ path: rel, parentId, name: rel ? nameOf(rel) : '', depth, lastSeenScanId: runId })
      .onConflictDoUpdate({
        target: [folders.libraryId, folders.path],
        set: { parentId, depth, lastSeenScanId: runId },
      })
      .returning({ id: folders.id });
    const subdirs: string[] = [];
    for await (const entry of source.list(rel)) {
      if (isSkippedName(entry.name) || entry.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        subdirs.push(childRel);
      } else if (entry.isFile()) {
        const kind = classifyByName(entry.name);
        if ('ignored' in kind) {
          ignored[kind.ignored]++;
          continue;
        }
        try {
          const st = await source.stat(childRel);
          buffer.push({ runId, path: childRel, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
        } catch {
          continue; // vanished while scanning
        }
        if (buffer.length >= 500) await flush();
      }
    }
    await flush();
    await checkpoint();
    for (const sub of subdirs.sort()) await walk(sub, folder!.id, depth + 1);
  };

  await walk('', null, 0);
  await flush();
  await db
    .update(scanRuns)
    .set({ counters: sql`${scanRuns.counters} || ${JSON.stringify({ ignored })}::jsonb` })
    .where(eq(scanRuns.id, runId));
}

// --- hash -----------------------------------------------------------------------------------

interface HashResult {
  hash: string;
  format: ImageFormat;
  extracted: Extracted;
}

async function hashOne(source: Source, metadata: MetadataReader, rel: string): Promise<HashResult> {
  const format = sniffFormat(await source.readHead(rel, 32));
  if (!format) throw new Error('Not a supported image (content does not match JPEG, HEIC or PNG)');
  const hash = createHash('sha256');
  await pipeline(source.openRead(rel), hash);
  const extracted = await metadata.read(source.absolute(rel));
  return { hash: hash.digest('hex'), format, extracted };
}

async function hashEntries(deps: ScanDeps, runId: string, checkpoint: () => Promise<void>) {
  const { db, source } = deps;
  // Unchanged files (same path, size and mtime as last time) are not read again. This is also
  // what makes a resumed scan skip finished work.
  await db.execute(sql`
    update scan_entries e set state = 'unchanged', content_hash = f.content_hash, format = f.format
    from files f
    where e.run_id = ${runId} and e.state = 'pending'
      and f.path = e.path and f.size = e.size and f.mtime_ms = e.mtime_ms`);

  for (;;) {
    const batch = await db
      .select({ path: scanEntries.path })
      .from(scanEntries)
      .where(and(eq(scanEntries.runId, runId), eq(scanEntries.state, 'pending')))
      .limit(HASH_BATCH);
    if (!batch.length) return;
    const results = await mapLimit(batch, deps.concurrency, async ({ path }) => {
      try {
        return { path, ok: await hashOne(source, deps.metadata, path) };
      } catch (err) {
        return { path, error: (err as Error).message.slice(0, 500) };
      }
    });
    await db.transaction(async (tx) => {
      for (const r of results) {
        const where = and(eq(scanEntries.runId, runId), eq(scanEntries.path, r.path));
        if ('ok' in r && r.ok) {
          await tx
            .update(scanEntries)
            .set({
              state: 'hashed',
              contentHash: r.ok.hash,
              format: r.ok.format,
              extracted: r.ok.extracted,
            })
            .where(where);
        } else {
          await tx.update(scanEntries).set({ state: 'error', error: r.error }).where(where);
        }
      }
    });
    await deps.afterHashBatch?.();
    await checkpoint();
  }
}

// --- reconcile ------------------------------------------------------------------------------

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function upsertExtracted(tx: Tx, fileId: string, ex: Extracted | null) {
  const v = { ...EMPTY_EXTRACTED, ...(ex ?? {}) };
  const values = {
    takenLocal: v.takenLocal,
    takenOffsetMinutes: v.takenOffsetMinutes,
    lat: v.lat,
    lon: v.lon,
    make: v.make,
    model: v.model,
    lens: v.lens,
    width: v.width,
    height: v.height,
    orientation: v.orientation,
    raw: v.raw,
    extractedAt: new Date(),
  };
  await tx
    .insert(extractedMetadata)
    .values({ fileId, ...values })
    .onConflictDoUpdate({ target: extractedMetadata.fileId, set: values });
}

async function reconcile(deps: ScanDeps, runId: string, checkpoint: () => Promise<void>) {
  const { db } = deps;
  const counters: Required<Omit<ScanCounters, 'ignored'>> = {
    new: 0,
    changed: 0,
    moved: 0,
    reappeared: 0,
    duplicate: 0,
    missing: 0,
  };
  const affected = new Set<string>();

  // Fast path: unchanged files that weren't missing just get marked as seen, in one statement.
  await db.execute(sql`
    with seen as (
      update files f set last_seen_scan_id = ${runId}, folder_id = fo.id
      from scan_entries e left join folders fo on fo.path = regexp_replace(e.path, '/?[^/]*$', '')
      where e.run_id = ${runId} and e.state = 'unchanged' and e.reconciled = false
        and f.path = e.path and f.missing_since is null
      returning e.path)
    update scan_entries e set reconciled = true from seen
    where e.run_id = ${runId} and e.path = seen.path`);

  for (;;) {
    const batch = await db
      .select()
      .from(scanEntries)
      .where(
        and(
          eq(scanEntries.runId, runId),
          eq(scanEntries.reconciled, false),
          sql`${scanEntries.state} <> 'pending'`,
        ),
      )
      .orderBy(scanEntries.path)
      .limit(RECONCILE_BATCH);
    if (!batch.length) break;

    await db.transaction(async (tx) => {
      const paths = batch.map((e) => e.path);
      const existingRows = await tx.select().from(files).where(inArray(files.path, paths));
      const existing = new Map(existingRows.map((f) => [f.path, f]));
      const folderRows = await tx
        .select({ id: folders.id, path: folders.path })
        .from(folders)
        .where(inArray(folders.path, [...new Set(paths.map(dirOf))]));
      const folderId = new Map(folderRows.map((f) => [f.path, f.id]));
      const now = new Date();

      for (const e of batch) {
        const known = existing.get(e.path);
        const fid = folderId.get(dirOf(e.path)) ?? null;
        const extracted = e.extracted as Extracted | null;

        if (e.state === 'error') {
          // Present but unreadable: keep what we knew, but don't call it missing.
          if (known) {
            await tx
              .update(files)
              .set({ lastSeenScanId: runId, folderId: fid })
              .where(eq(files.id, known.id));
          }
        } else if (known) {
          const wasMissing = known.missingSince !== null;
          if (known.contentHash === e.contentHash) {
            await tx
              .update(files)
              .set({
                size: e.size,
                mtimeMs: e.mtimeMs,
                lastSeenScanId: runId,
                missingSince: null,
                folderId: fid,
                updatedAt: now,
              })
              .where(eq(files.id, known.id));
            if (e.state === 'hashed') await upsertExtracted(tx, known.id, extracted);
          } else {
            // D2.4 "changed in place": same item, curated metadata untouched, extracted refreshed.
            await tx
              .update(files)
              .set({
                contentHash: e.contentHash!,
                format: e.format!,
                size: e.size,
                mtimeMs: e.mtimeMs,
                lastSeenScanId: runId,
                missingSince: null,
                folderId: fid,
                updatedAt: now,
              })
              .where(eq(files.id, known.id));
            await upsertExtracted(tx, known.id, extracted);
            await tx.insert(fileEvents).values({
              itemId: known.itemId,
              fileId: known.id,
              kind: 'changed',
              scanId: runId,
              details: { path: e.path, oldHash: known.contentHash, newHash: e.contentHash },
            });
            counters.changed++;
          }
          if (wasMissing) {
            await tx.insert(fileEvents).values({
              itemId: known.itemId,
              fileId: known.id,
              kind: 'reappeared',
              scanId: runId,
              details: { path: e.path },
            });
            counters.reappeared++;
          }
          affected.add(known.itemId);
        } else {
          // A path we haven't seen before. Same content as a file that's gone (missing, or not
          // found in this scan) means it moved: relink, keeping all curation (D2.4).
          const [gone] = await tx
            .select()
            .from(files)
            .where(
              and(
                eq(files.contentHash, e.contentHash!),
                sql`(${files.missingSince} is not null or not exists (
                  select 1 from scan_entries s where s.run_id = ${runId} and s.path = ${files.path}))`,
              ),
            )
            .orderBy(sql`${files.missingSince} nulls last`)
            .limit(1);
          if (gone) {
            await tx
              .update(files)
              .set({
                path: e.path,
                folderId: fid,
                size: e.size,
                mtimeMs: e.mtimeMs,
                lastSeenScanId: runId,
                missingSince: null,
                updatedAt: now,
              })
              .where(eq(files.id, gone.id));
            const kind = gone.missingSince ? 'reappeared' : 'moved';
            await tx.insert(fileEvents).values({
              itemId: gone.itemId,
              fileId: gone.id,
              kind,
              scanId: runId,
              details: { from: gone.path, to: e.path },
            });
            counters[kind]++;
            affected.add(gone.itemId);
          } else {
            const [twin] = await tx
              .select({ itemId: files.itemId })
              .from(files)
              .where(eq(files.contentHash, e.contentHash!))
              .limit(1);
            if (twin) {
              // Same content at another path: one item, another file (D2.4, D2.5).
              const [f] = await tx
                .insert(files)
                .values({
                  itemId: twin.itemId,
                  role: 'duplicate',
                  path: e.path,
                  folderId: fid,
                  size: e.size,
                  mtimeMs: e.mtimeMs,
                  contentHash: e.contentHash!,
                  format: e.format!,
                  lastSeenScanId: runId,
                })
                .returning({ id: files.id });
              await upsertExtracted(tx, f!.id, extracted);
              await tx.insert(fileEvents).values({
                itemId: twin.itemId,
                fileId: f!.id,
                kind: 'duplicate',
                scanId: runId,
                details: { path: e.path },
              });
              counters.duplicate++;
            } else {
              // New photo: a new item in the Inbox (D4.1).
              const [item] = await tx
                .insert(items)
                .values({ inbox: true })
                .returning({ id: items.id });
              const [f] = await tx
                .insert(files)
                .values({
                  itemId: item!.id,
                  role: 'primary',
                  path: e.path,
                  folderId: fid,
                  size: e.size,
                  mtimeMs: e.mtimeMs,
                  contentHash: e.contentHash!,
                  format: e.format!,
                  lastSeenScanId: runId,
                })
                .returning({ id: files.id });
              await tx.update(items).set({ primaryFileId: f!.id }).where(eq(items.id, item!.id));
              await upsertExtracted(tx, f!.id, extracted);
              await tx.insert(fileEvents).values({
                itemId: item!.id,
                fileId: f!.id,
                kind: 'added',
                scanId: runId,
                details: { path: e.path },
              });
              counters.new++;
              affected.add(item!.id);
            }
          }
        }
        await tx
          .update(scanEntries)
          .set({ reconciled: true })
          .where(and(eq(scanEntries.runId, runId), eq(scanEntries.path, e.path)));
      }
    });
    await addCounters(db, runId, counters);
    for (const k of Object.keys(counters) as (keyof typeof counters)[]) counters[k] = 0;
    await checkpoint();
  }

  // Anything known but not found this time is missing. Curated metadata is kept (D7.3).
  await db.transaction(async (tx) => {
    const gone = await tx.execute<{ id: string; item_id: string; path: string }>(sql`
      update files set missing_since = now()
      where last_seen_scan_id is distinct from ${runId} and missing_since is null
      returning id, item_id, path`);
    for (const f of gone.rows) {
      await tx.insert(fileEvents).values({
        itemId: f.item_id,
        fileId: f.id,
        kind: 'missing',
        scanId: runId,
        details: { path: f.path },
      });
      affected.add(f.item_id);
    }
    counters.missing = gone.rows.length;

    // An item whose primary file went missing but still has a present duplicate shows that one.
    const promoted = await tx.execute<{ item_id: string }>(sql`
      with candidates as (
        select distinct on (i.id) i.id as item_id, i.primary_file_id as old_id, d.id as new_id
        from items i
        join files p on p.id = i.primary_file_id and p.missing_since is not null
        join files d on d.item_id = i.id and d.missing_since is null and d.id <> p.id
        order by i.id, d.path),
      demote as (update files f set role = 'duplicate' from candidates c where f.id = c.old_id),
      promote as (update files f set role = 'primary' from candidates c where f.id = c.new_id)
      update items i set primary_file_id = c.new_id from candidates c where i.id = c.item_id
      returning i.id as item_id`);
    for (const r of promoted.rows) affected.add(r.item_id);

    await tx.execute(sql`
      update items i set missing = m.all_missing, updated_at = now()
      from (select item_id, bool_and(missing_since is not null) as all_missing from files group by item_id) m
      where m.item_id = i.id and i.missing is distinct from m.all_missing`);

    // Folders not found this scan are gone from the Folders view (D5.2: as of the last scan).
    await tx.execute(sql`delete from folders where last_seen_scan_id is distinct from ${runId}`);
  });
  await addCounters(db, runId, counters);
  await refreshEffective(db, [...affected], deps.defaultZone);
  await refreshSearchText(db, affected);
}

async function addCounters(db: Db, runId: string, delta: Record<string, number>) {
  await db.execute(sql`
    update scan_runs set counters = counters || (
      select coalesce(jsonb_object_agg(k, coalesce((counters->>k)::int, 0) + v::int), '{}'::jsonb)
      from jsonb_each_text(${JSON.stringify(delta)}::jsonb) as d(k, v))
    where id = ${runId}`);
}
