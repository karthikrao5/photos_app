import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { and, eq, isNull, sql } from 'drizzle-orm';
import sharp, { type Sharp } from 'sharp';
import type { Db } from '../db/client.ts';
import { currentLibraryId } from '../db/scope.ts';
import { derivatives, files } from '../db/schema.ts';
import { type BlobStore, keys } from '../storage/blob-store.ts';
import type { FileRef, Originals } from './originals.ts';

const exec = promisify(execFile);

/**
 * Generated images live in object storage under `derived/<library>/` (ADR-0012, D12.5), never
 * next to the originals (D2.1), named by content hash so moved and duplicate files share them.
 * All of it can be deleted and regenerated (D7.2). Metadata, including GPS, is stripped from
 * every output (D6.4).
 */
export const DERIVATIVE_SPECS = {
  thumb: { size: 512, quality: 75 },
  preview: { size: 2048, quality: 82 },
} as const;
export type GeneratedKind = keyof typeof DERIVATIVE_SPECS;

export const derivedKey = (libraryId: string, hash: string, kind: 'thumb' | 'preview' | 'full') =>
  keys.derived(libraryId, hash, kind);

let heifDecAvailable: Promise<boolean> | undefined;
export function hasHeifDecoder(): Promise<boolean> {
  heifDecAvailable ??= exec('heif-dec', ['--version']).then(
    () => true,
    () => false,
  );
  return heifDecAvailable;
}

/**
 * HEIC/HEIF (HEVC) can't be decoded by sharp's bundled libvips, so libheif's `heif-dec` decodes
 * it to a temporary JPEG in the in-memory /tmp first. heif-dec applies the HEIF
 * rotation/mirroring itself.
 */
export async function decodeHeic(absoluteInput: string): Promise<string> {
  if (!(await hasHeifDecoder())) {
    throw new Error(
      'HEIC decoding is not available on this server (heif-dec from libheif-examples is missing)',
    );
  }
  const out = path.join(tmpdir(), `photos-${randomUUID()}.jpg`);
  await exec('heif-dec', ['--quality', '95', absoluteInput, out], { timeout: 120_000 });
  return out;
}

/**
 * Prepares a decoded, correctly oriented sharp input for a file. The caller must call cleanup().
 */
export async function openImage(
  originals: Originals,
  file: FileRef,
): Promise<{ image: Sharp; cleanup: () => Promise<void> }> {
  const local = await originals.localPath(file);
  try {
    if (file.format === 'heic') {
      const tmp = await decodeHeic(local.path);
      // sharp reads lazily: the decoded file is kept until cleanup.
      return {
        image: sharp(tmp, { failOn: 'none' }),
        cleanup: async () => {
          await rm(tmp, { force: true });
          await local.cleanup();
        },
      };
    }
    // Applies the EXIF orientation (D2.6); output carries no metadata.
    return { image: sharp(local.path, { failOn: 'none' }).rotate(), cleanup: local.cleanup };
  } catch (err) {
    await local.cleanup();
    throw err;
  }
}

/** Generates the thumbnail and preview for one content hash. */
export async function generateDerivatives(
  db: Db,
  originals: Originals,
  blob: BlobStore,
  hash: string,
): Promise<void> {
  const [file] = await db
    .select({
      libraryId: files.libraryId,
      sourceId: files.sourceId,
      path: files.path,
      format: files.format,
      contentHash: files.contentHash,
    })
    .from(files)
    .where(and(eq(files.contentHash, hash), isNull(files.missingSince)))
    .limit(1);
  const kinds = Object.keys(DERIVATIVE_SPECS) as GeneratedKind[];
  if (!file) {
    await db
      .update(derivatives)
      .set({ status: 'failed', error: 'No readable file has this content', updatedAt: new Date() })
      .where(eq(derivatives.contentHash, hash));
    return;
  }

  let opened: Awaited<ReturnType<typeof openImage>> | undefined;
  try {
    opened = await openImage(originals, file);
    for (const kind of kinds) {
      const { size, quality } = DERIVATIVE_SPECS[kind];
      const { data, info } = await opened.image
        .clone()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
      await blob.putIfAbsent(derivedKey(file.libraryId, hash, kind), data, {
        contentType: 'image/webp',
      });
      await db
        .insert(derivatives)
        .values({
          contentHash: hash,
          kind,
          status: 'ready',
          width: info.width,
          height: info.height,
          bytes: data.length,
        })
        .onConflictDoUpdate({
          target: [derivatives.libraryId, derivatives.contentHash, derivatives.kind],
          set: {
            status: 'ready',
            width: info.width,
            height: info.height,
            bytes: data.length,
            error: null,
            updatedAt: new Date(),
          },
        });
    }
  } catch (err) {
    await db
      .update(derivatives)
      .set({ status: 'failed', error: (err as Error).message.slice(0, 500), updatedAt: new Date() })
      .where(and(eq(derivatives.contentHash, hash), sql`${derivatives.kind} <> 'full'`));
    throw err;
  } finally {
    await opened?.cleanup();
  }
}

/** Queues derivatives for every present primary file that has none yet; returns the hashes. */
export async function pendingDerivativeHashes(db: Db, only?: string): Promise<string[]> {
  // `only`: one new photo's content (after an upload), instead of every file in the library.
  const rows = await db.execute<{ content_hash: string }>(sql`
    insert into derivatives (content_hash, kind)
    select distinct f.content_hash, k.kind::derivative_kind
    from files f cross join (values ('thumb'), ('preview')) as k(kind)
    where f.role = 'primary' and f.missing_since is null
      and (${only ?? null}::text is null or f.content_hash = ${only ?? null})
    on conflict do nothing
    returning content_hash`);
  return [...new Set(rows.rows.map((r) => r.content_hash))];
}

/** "Rebuild thumbnails": forget every generated image of the library and start over (D7.2). */
export async function resetDerivatives(db: Db, blob: BlobStore): Promise<void> {
  await db.delete(derivatives);
  await blob.removePrefix(keys.derivedPrefix(currentLibraryId()));
}
