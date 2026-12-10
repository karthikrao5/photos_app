import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../../src/db/client.ts';
import { files, scanRuns, sources } from '../../src/db/schema.ts';
import { generateDerivatives, pendingDerivativeHashes } from '../../src/library/derive.ts';
import type { MetadataReader } from '../../src/library/extract.ts';
import { runScan } from '../../src/library/scanner.ts';
import { createOriginals } from '../../src/library/originals.ts';
import { createSource } from '../../src/library/source.ts';
import { testStores } from './storage.ts';
import { s3OriginalStore } from '../../src/storage/original-store.ts';

export interface PhotoExif {
  taken?: string;
  offset?: string;
  orientation?: number;
  gps?: boolean;
  model?: string;
}

/**
 * A temporary folder attached to the current library as its folder source (under the photos
 * root os.tmpdir()), plus helpers to fill it, scan it and generate thumbnails into the test
 * bucket.
 */
export function libraryFixture(db: Db, metadata: MetadataReader) {
  const { blob } = testStores();
  const ctx = {
    root: '',
    sourceId: '',
    blob,
    originals: createOriginals(db, s3OriginalStore(blob), os.tmpdir(), 'Uploads'),
    async setup() {
      await db.execute(
        sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, uploads cascade`,
      );
      await ctx.attachFolder(db);
    },
    /**
     * A new temporary folder, attached as the library's folder source. `owner` must be able to
     * create sources (the app role can't); `libraryId` defaults to the connection's library.
     */
    async attachFolder(owner: Db, libraryId?: string) {
      ctx.root = await mkdtemp(path.join(os.tmpdir(), 'photos-src-'));
      const lib = libraryId
        ? sql`${libraryId}::uuid`
        : sql`current_setting('app.library_id')::uuid`;
      await owner.execute(sql`delete from sources where kind = 'folder' and library_id = ${lib}`);
      const [src] = await owner
        .insert(sources)
        .values({
          ...(libraryId ? { libraryId } : {}),
          kind: 'folder',
          name: 'Photos',
          rootPath: path.basename(ctx.root),
        })
        .returning({ id: sources.id });
      ctx.sourceId = src!.id;
      ctx.originals = createOriginals(db, s3OriginalStore(blob), os.tmpdir(), 'Uploads');
    },
    async teardown() {
      await rm(ctx.root, { recursive: true, force: true });
    },
    /** A small JPEG whose content (and hash) depends on `seed`. */
    async photo(rel: string, seed: number, exif: PhotoExif = {}) {
      const abs = path.join(ctx.root, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      const background = { r: (seed * 37) % 256, g: (seed * 91) % 256, b: (seed * 53) % 256 };
      let img = sharp({ create: { width: 40, height: 20, channels: 3, background } }).jpeg();
      if (exif.orientation) img = img.withMetadata({ orientation: exif.orientation });
      img = img.withExifMerge({
        IFD0: { Make: 'TestCam', ...(exif.model ? { Model: exif.model } : {}) },
        IFD2: {
          ...(exif.taken ? { DateTimeOriginal: exif.taken } : {}),
          ...(exif.offset ? { OffsetTimeOriginal: exif.offset } : {}),
        },
        ...(exif.gps
          ? {
              IFD3: {
                GPSLatitudeRef: 'N',
                GPSLatitude: '35/1 39/1 2950/100',
                GPSLongitudeRef: 'E',
                GPSLongitude: '139/1 41/1 0/1',
              },
            }
          : {}),
      });
      await img.toFile(abs);
      const t = new Date(Date.now() - 100_000 + seed * 1000);
      await utimes(abs, t, t);
      return abs;
    },
    source: () => createSource(ctx.root),
    async scan(defaultZone = 'UTC') {
      const [run] = await db.insert(scanRuns).values({}).returning();
      await runScan(
        { db, source: ctx.source(), sourceId: ctx.sourceId, metadata, defaultZone, concurrency: 2 },
        run!.id,
      );
      return (await db.select().from(scanRuns).where(eq(scanRuns.id, run!.id)))[0]!;
    },
    /** Generates every queued (or not yet queued) thumbnail and preview. */
    async thumbnails() {
      await pendingDerivativeHashes(db);
      const pending = await db.execute<{ content_hash: string }>(
        sql`select distinct content_hash from derivatives where status = 'pending'`,
      );
      for (const { content_hash } of pending.rows) {
        await generateDerivatives(db, ctx.originals, ctx.blob, content_hash);
      }
    },
    async itemAt(rel: string): Promise<string> {
      const [f] = await db.select({ itemId: files.itemId }).from(files).where(eq(files.path, rel));
      if (!f) throw new Error(`no file at ${rel}`);
      return f.itemId;
    },
  };
  return ctx;
}
