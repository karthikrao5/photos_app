import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../../src/db/client.ts';
import { files, scanRuns } from '../../src/db/schema.ts';
import { generateDerivatives, pendingDerivativeHashes } from '../../src/library/derive.ts';
import type { MetadataReader } from '../../src/library/extract.ts';
import { runScan } from '../../src/library/scanner.ts';
import { createSource } from '../../src/library/source.ts';

export interface PhotoExif {
  taken?: string;
  offset?: string;
  orientation?: number;
  gps?: boolean;
  model?: string;
}

/** A temporary photos folder plus helpers to fill it, scan it and generate thumbnails. */
export function libraryFixture(db: Db, metadata: MetadataReader) {
  const ctx = {
    root: '',
    dataDir: '',
    async setup() {
      await db.execute(
        sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives cascade`,
      );
      ctx.root = await mkdtemp(path.join(os.tmpdir(), 'photos-src-'));
      ctx.dataDir = await mkdtemp(path.join(os.tmpdir(), 'photos-data-'));
    },
    async teardown() {
      await rm(ctx.root, { recursive: true, force: true });
      await rm(ctx.dataDir, { recursive: true, force: true });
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
      await runScan({ db, source: ctx.source(), metadata, defaultZone, concurrency: 2 }, run!.id);
      return (await db.select().from(scanRuns).where(eq(scanRuns.id, run!.id)))[0]!;
    },
    /** Generates every queued (or not yet queued) thumbnail and preview. */
    async thumbnails() {
      await pendingDerivativeHashes(db);
      const pending = await db.execute<{ content_hash: string }>(
        sql`select distinct content_hash from derivatives where status = 'pending'`,
      );
      for (const { content_hash } of pending.rows) {
        await generateDerivatives(db, ctx.source(), ctx.dataDir, content_hash);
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
