import path from 'node:path';
import type { Readable } from 'node:stream';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { currentLibraryId } from '../db/scope.ts';
import { files, uploads } from '../db/schema.ts';
import type { OriginalStore } from '../storage/original-store.ts';
import { refreshEffective } from './effective.ts';
import type { MetadataReader } from './extract.ts';
import { sniffFormat } from './formats.ts';
import { addFile, ensureFolders } from './ingest.ts';
import type { Originals } from './originals.ts';
import { refreshAnalysisText } from './analysis-text.ts';
import { refreshSearchText } from './search-index.ts';

/**
 * Uploads (ADR-0012): accepting one stores the original for good, then processing turns a
 * photo into an item in the Inbox (D12.4). Videos are kept and counted against the quota but
 * not shown (D12.6). Anything else is refused.
 */
export const VIDEO_EXTENSIONS = new Set(['mov', 'mp4', 'm4v', '3gp', 'hevc']);

export type RefusalReason = 'no_source' | 'bad_path' | 'unsupported' | 'exists' | 'quota';
export class UploadRefused extends Error {
  constructor(
    readonly reason: RefusalReason,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A client's path → the upload source's path: '/'-separated, no empty, `.` or `..` segments,
 * no hidden names. Null if it can't be one.
 */
export function normalizeUploadPath(raw: string): string | null {
  const parts = raw.replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.length > 32) return null;
  for (const p of parts) {
    if (p === '.' || p === '..' || p.startsWith('.') || p.length > 255) return null;
    if (/[\u0000-\u001f]/.test(p)) return null;
  }
  return parts.join('/');
}

/**
 * Whether a file of `length` bytes at `path` would go over the library's quota, checked before
 * receiving it. A path already stored is let through: same content adds nothing.
 */
export async function exceedsQuota(db: Db, rawPath: string, length: number): Promise<boolean> {
  const rel = normalizeUploadPath(rawPath);
  const r = (
    await db.execute<{ room: number | null; taken: boolean }>(
      sql`select (l.quota_bytes - l.used_bytes)::float8 as room,
            exists (select 1 from uploads u join sources s on s.id = u.source_id
                    where s.kind = 'upload' and u.path = ${rel ?? ''}) as taken
          from libraries l where l.id = current_setting('app.library_id')::uuid`,
    )
  ).rows[0];
  return !!r && r.room !== null && !r.taken && length > r.room;
}

/**
 * For resuming an upload (ADR-0014, D14.4): which paths already hold a file of that size
 * (`stored`: not sent again) and which hold a different one (`taken`: would be refused).
 */
export async function storedPaths(
  db: Db,
  files: { path: string; size: number }[],
): Promise<{ stored: string[]; taken: string[] }> {
  const wanted = new Map<string, { path: string; size: number }>();
  for (const f of files) {
    const rel = normalizeUploadPath(f.path);
    if (rel) wanted.set(rel, f);
  }
  if (!wanted.size) return { stored: [], taken: [] };
  const rows = (
    await db.execute<{ path: string; size: number }>(
      sql`select u.path, u.size::float8 as size from uploads u join sources s on s.id = u.source_id
          where s.kind = 'upload'
            and u.path in (select jsonb_array_elements_text(${JSON.stringify([...wanted.keys()])}::jsonb))`,
    )
  ).rows;
  const stored: string[] = [];
  const taken: string[] = [];
  for (const r of rows) {
    const f = wanted.get(r.path)!;
    (r.size === f.size ? stored : taken).push(f.path);
  }
  return { stored, taken };
}

/** ISO base media files (mov, mp4, m4v, 3gp) have `ftyp` at offset 4; raw HEVC a start code. */
function looksLikeVideo(ext: string, head: Buffer): boolean {
  if (ext === 'hevc')
    return (
      head.subarray(0, 3).equals(Buffer.from([0, 0, 1])) ||
      head.subarray(0, 4).equals(Buffer.from([0, 0, 0, 1]))
    );
  return head.subarray(4, 8).toString('latin1') === 'ftyp';
}

export interface AcceptedUpload {
  status: 'created' | 'unchanged';
  uploadId: string;
  kind: 'photo' | 'video';
}

export interface UploadDeps {
  db: Db;
  /** Where originals are kept (ADR-0014, D14.1). */
  store: OriginalStore;
  /** Queues processing of an accepted photo. */
  enqueue: (uploadId: string) => Promise<void>;
}

/**
 * Stores an upload in the current library. The same content at the same path is accepted
 * again without change; different content at a taken path is refused, never replaced (D12.2).
 * Storage use only grows for content the library doesn't hold yet (D10.4).
 */
export async function acceptUpload(
  { db, store, enqueue }: UploadDeps,
  input: { path: string; body: Readable },
): Promise<AcceptedUpload> {
  const rel = normalizeUploadPath(input.path);
  if (!rel) {
    input.body.resume();
    throw new UploadRefused('bad_path', 'That isn’t a usable file name.');
  }
  const [source] = await db
    .execute<{ id: string }>(
      sql`select id from sources
          where kind = 'upload' and library_id = current_setting('app.library_id')::uuid`,
    )
    .then((r) => r.rows);
  if (!source) {
    input.body.resume();
    throw new UploadRefused('no_source', 'This library can’t receive uploads.');
  }
  const libraryId = currentLibraryId();

  const staged = await store.stage(input.body);
  let promoted = false;
  try {
    const ext = path.extname(rel).slice(1).toLowerCase();
    const photo = sniffFormat(staged.head);
    const kind: 'photo' | 'video' | null = photo
      ? 'photo'
      : VIDEO_EXTENSIONS.has(ext) && looksLikeVideo(ext, staged.head)
        ? 'video'
        : null;
    if (!kind || staged.size === 0) {
      throw new UploadRefused(
        'unsupported',
        'Only photos (JPEG, HEIC, PNG) and videos (MOV, MP4, M4V, 3GP, HEVC) can be uploaded.',
      );
    }
    const result = await db.transaction(async (tx) => {
      // One upload of given content at a time, so storage use is counted once; one per path, so
      // two files can't both claim it (in the originals folder a path is a file, D14.2).
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${libraryId}:${staged.sha256}`}, 0))`,
      );
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${libraryId}:path:${rel}`}, 0))`,
      );
      const [taken] = await tx
        .select({ id: uploads.id, hash: uploads.contentHash, kind: uploads.kind })
        .from(uploads)
        .where(and(eq(uploads.sourceId, source.id), eq(uploads.path, rel)));
      if (taken) {
        if (taken.hash !== staged.sha256) {
          throw new UploadRefused('exists', 'A different file is already stored at that path.');
        }
        return { status: 'unchanged' as const, uploadId: taken.id, kind: taken.kind };
      }
      const [held] = await tx
        .select({ id: uploads.id })
        .from(uploads)
        .where(eq(uploads.contentHash, staged.sha256))
        .limit(1);
      if (!held) {
        const r = await tx.execute<{ ok: boolean }>(
          sql`select reserve_library_bytes(${staged.size}) as ok`,
        );
        if (!r.rows[0]?.ok) {
          throw new UploadRefused('quota', 'This library has no storage left for this file.');
        }
      }
      // Stored for good before the row exists; a failed insert leaves an original that a retry
      // of the same file finds in place ('exists'), never a row without its original.
      const placed = await store.commit(staged, {
        libraryId,
        contentHash: staged.sha256,
        path: rel,
      });
      promoted = true;
      if (placed === 'conflict') {
        throw new UploadRefused('exists', 'A different file is already stored at that path.');
      }
      const [row] = await tx
        .insert(uploads)
        .values({
          sourceId: source.id,
          path: rel,
          contentHash: staged.sha256,
          size: staged.size,
          format: photo ?? ext,
          kind,
          status: kind === 'video' ? 'kept' : 'pending',
        })
        .returning({ id: uploads.id });
      return { status: 'created' as const, uploadId: row!.id, kind };
    });
    if (result.status === 'created' && result.kind === 'photo') await enqueue(result.uploadId);
    return result;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw new UploadRefused('exists', 'A different file is already stored at that path.');
    }
    throw err;
  } finally {
    if (!promoted) await store.discard(staged).catch(() => {});
  }
}

export interface ProcessDeps {
  db: Db;
  originals: Originals;
  metadata: MetadataReader;
  defaultZone: () => Promise<string>;
  /** Queues thumbnails for this content, if it has none yet. */
  queueDerivatives: (contentHash: string) => Promise<unknown>;
}

/**
 * Turns an accepted photo into a file of the library: a new item in the Inbox, or another file
 * of the item with that content (D12.4, D2.5). A failure keeps the original and marks the upload
 * failed, for the library's banner and Retry.
 */
export async function processUpload(deps: ProcessDeps, uploadId: string): Promise<void> {
  const { db } = deps;
  const [u] = await db.select().from(uploads).where(eq(uploads.id, uploadId));
  if (!u || u.status !== 'pending') return;
  try {
    const file = {
      libraryId: u.libraryId,
      sourceId: u.sourceId,
      path: u.path,
      contentHash: u.contentHash,
      format: u.format,
    };
    const local = await deps.originals.localPath(file);
    let extracted;
    try {
      extracted = await deps.metadata.read(local.path);
    } finally {
      await local.cleanup();
    }
    const itemId = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: files.id, itemId: files.itemId })
        .from(files)
        .where(and(eq(files.sourceId, u.sourceId), eq(files.path, u.path)));
      const added = existing
        ? { fileId: existing.id, itemId: existing.itemId }
        : await addFile(tx, {
            sourceId: u.sourceId,
            path: u.path,
            folderId: await ensureFolders(
              tx,
              u.sourceId,
              path.posix.dirname(u.path).replace(/^\.$/, ''),
            ),
            size: u.size,
            mtimeMs: u.createdAt.getTime(),
            contentHash: u.contentHash,
            format: u.format as 'jpeg' | 'heic' | 'png',
            extracted,
            scanId: null,
          });
      await tx
        .update(uploads)
        .set({ status: 'done', fileId: added.fileId, error: null, processedAt: new Date() })
        .where(eq(uploads.id, u.id));
      return added.itemId;
    });
    await refreshEffective(db, [itemId], await deps.defaultZone());
    await refreshSearchText(db, [itemId]);
    await refreshAnalysisText(db, { itemIds: [itemId] });
    await deps.queueDerivatives(u.contentHash);
  } catch (err) {
    await db
      .update(uploads)
      .set({
        status: 'failed',
        error: (err as Error).message.slice(0, 500),
        attempts: sql`${uploads.attempts} + 1`,
        processedAt: new Date(),
      })
      .where(eq(uploads.id, u.id));
  }
}

/** Uploads that need attention, and videos kept but not shown (D12.4, D12.6). */
export async function uploadProblems(db: Db) {
  const failed = await db
    .select({
      id: uploads.id,
      path: uploads.path,
      error: uploads.error,
      attempts: uploads.attempts,
      createdAt: uploads.createdAt,
    })
    .from(uploads)
    .where(eq(uploads.status, 'failed'))
    .orderBy(desc(uploads.createdAt))
    .limit(200);
  const [videos] = await db
    .execute<{ count: number; bytes: number }>(
      sql`select count(*)::int as count, coalesce(sum(size), 0)::float8 as bytes
          from uploads where kind = 'video'`,
    )
    .then((r) => r.rows);
  return { failed, videos: videos ?? { count: 0, bytes: 0 } };
}

/** Puts failed uploads (all, or one) back in line; returns their ids for queueing. */
export async function retryUploads(db: Db, id?: string): Promise<string[]> {
  const rows = await db
    .update(uploads)
    .set({ status: 'pending', error: null })
    .where(and(eq(uploads.status, 'failed'), id ? eq(uploads.id, id) : undefined))
    .returning({ id: uploads.id });
  return rows.map((r) => r.id);
}
