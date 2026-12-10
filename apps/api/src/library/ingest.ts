import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractedMetadata, fileEvents, files, folders, items } from '../db/schema.ts';
import { EMPTY_EXTRACTED, type Extracted } from './extract.ts';
import type { ImageFormat } from './formats.ts';

/**
 * Adding a file the library hasn't seen at this path, shared by folder scans and uploads
 * (ADR-0002 D2.4, ADR-0012 D12.4): the same content as a file it has means another file of that
 * item (a duplicate, D2.5); anything else is a new item in the Inbox (D4.1).
 */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function upsertExtracted(tx: Tx, fileId: string, ex: Extracted | null) {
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

export interface NewFile {
  sourceId: string;
  path: string;
  folderId: string | null;
  size: number;
  mtimeMs: number;
  contentHash: string;
  format: ImageFormat;
  extracted: Extracted | null;
  /** The scan that found it; null for uploads. */
  scanId: string | null;
}

export async function addFile(
  tx: Tx,
  f: NewFile,
): Promise<{ kind: 'new' | 'duplicate'; itemId: string; fileId: string }> {
  const values = {
    sourceId: f.sourceId,
    path: f.path,
    folderId: f.folderId,
    size: f.size,
    mtimeMs: f.mtimeMs,
    contentHash: f.contentHash,
    format: f.format,
    lastSeenScanId: f.scanId,
  };
  const details = { path: f.path, ...(f.scanId ? {} : { upload: true }) };
  const [twin] = await tx
    .select({ itemId: files.itemId })
    .from(files)
    .where(eq(files.contentHash, f.contentHash))
    .limit(1);
  if (twin) {
    const [row] = await tx
      .insert(files)
      .values({ ...values, itemId: twin.itemId, role: 'duplicate' })
      .returning({ id: files.id });
    await upsertExtracted(tx, row!.id, f.extracted);
    await tx.insert(fileEvents).values({
      itemId: twin.itemId,
      fileId: row!.id,
      kind: 'duplicate',
      scanId: f.scanId,
      details,
    });
    return { kind: 'duplicate', itemId: twin.itemId, fileId: row!.id };
  }
  const [item] = await tx.insert(items).values({ inbox: true }).returning({ id: items.id });
  const [row] = await tx
    .insert(files)
    .values({ ...values, itemId: item!.id, role: 'primary' })
    .returning({ id: files.id });
  await tx.update(items).set({ primaryFileId: row!.id }).where(eq(items.id, item!.id));
  await upsertExtracted(tx, row!.id, f.extracted);
  await tx.insert(fileEvents).values({
    itemId: item!.id,
    fileId: row!.id,
    kind: 'added',
    scanId: f.scanId,
    details,
  });
  return { kind: 'new', itemId: item!.id, fileId: row!.id };
}

/** The folder rows for a path in a source, created as needed; returns the deepest one's id. */
export async function ensureFolders(tx: Tx, sourceId: string, dir: string): Promise<string> {
  const parts = dir ? dir.split('/') : [];
  let parentId: string | null = null;
  for (let depth = 0; depth <= parts.length; depth++) {
    const p = parts.slice(0, depth).join('/');
    const [existing] = await tx
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.sourceId, sourceId), eq(folders.path, p)));
    if (existing) {
      parentId = existing.id;
      continue;
    }
    const [created]: { id: string }[] = await tx
      .insert(folders)
      .values({ sourceId, path: p, parentId, name: parts[depth - 1] ?? '', depth })
      .onConflictDoUpdate({
        target: [folders.sourceId, folders.path],
        set: { depth: sql`excluded.depth` },
      })
      .returning({ id: folders.id });
    parentId = created!.id;
  }
  return parentId!;
}
