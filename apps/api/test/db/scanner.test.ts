import { chmod, copyFile, mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import {
  derivatives,
  fileEvents,
  files,
  folders,
  items,
  scanRuns,
  sources,
} from '../../src/db/schema.ts';
import {
  DERIVATIVE_SPECS,
  generateDerivatives,
  pendingDerivativeHashes,
} from '../../src/library/derive.ts';
import { createOriginals, type Originals } from '../../src/library/originals.ts';
import { keys } from '../../src/storage/blob-store.ts';
import { TEST_LIBRARY_ID } from './ids.ts';
import { testStores } from './storage.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { runScan, type ScanDeps } from '../../src/library/scanner.ts';
import { createScanControl } from '../../src/library/scans.ts';
import { createSource, type Source } from '../../src/library/source.ts';
import { s3OriginalStore } from '../../src/storage/original-store.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const { blob } = testStores();
let root: string;
let sourceId: string;
let originals: Originals;

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives cascade`,
  );
  root = await mkdtemp(path.join(os.tmpdir(), 'photos-src-'));
  // The library's folder source is this temporary folder under the photos root os.tmpdir().
  await db.execute(sql`delete from sources where kind = 'folder'`);
  const [src] = await db
    .insert(sources)
    .values({ kind: 'folder', name: 'Photos', rootPath: path.basename(root) })
    .returning({ id: sources.id });
  sourceId = src!.id;
  originals = createOriginals(db, s3OriginalStore(blob), os.tmpdir(), 'Uploads');
});
afterEach(async () => {
  await chmod(root, 0o755).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

/** A small JPEG; `seed` changes the pixels, so different seeds have different content hashes. */
async function photo(
  rel: string,
  seed: number,
  exif: { taken?: string; offset?: string; orientation?: number; gps?: boolean } = {},
) {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  const color = { r: (seed * 37) % 256, g: (seed * 91) % 256, b: (seed * 53) % 256 };
  let img = sharp({ create: { width: 40, height: 20, channels: 3, background: color } }).jpeg();
  if (exif.orientation) img = img.withMetadata({ orientation: exif.orientation });
  img = img.withExifMerge({
    IFD0: { Make: 'TestCam' },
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
  // Distinct mtimes, so "changed in place" is detected even within one second.
  const t = new Date(Date.now() - 100_000 + seed * 1000);
  await utimes(abs, t, t);
  return abs;
}

let hashReads = 0;
function countingSource(): Source {
  const s = createSource(root);
  return {
    ...s,
    openRead: (rel, range) => {
      hashReads++;
      return s.openRead(rel, range);
    },
  };
}

function deps(overrides: Partial<ScanDeps> = {}): ScanDeps {
  return {
    db,
    source: countingSource(),
    sourceId,
    metadata,
    defaultZone: 'UTC',
    concurrency: 2,
    ...overrides,
  };
}

async function scan(overrides: Partial<ScanDeps> = {}) {
  const [run] = await db.insert(scanRuns).values({}).returning();
  await runScan(deps(overrides), run!.id);
  const [done] = await db.select().from(scanRuns).where(eq(scanRuns.id, run!.id));
  return done!;
}

const allFiles = () => db.select().from(files).orderBy(asc(files.path));
const fileAt = async (p: string) => (await db.select().from(files).where(eq(files.path, p)))[0];
const itemOf = async (id: string) => (await db.select().from(items).where(eq(items.id, id)))[0]!;
const events = async (kind: string) =>
  db
    .select()
    .from(fileEvents)
    .where(sql`${fileEvents.kind} = ${kind}`);

describe('scanner (ADR-0002, D2.3–D2.6)', () => {
  it('indexes new images into the Inbox, counts ignored files and mirrors folders', async () => {
    await photo('2024/a.jpg', 1, { taken: '2024:06:01 10:00:00', offset: '+02:00', gps: true });
    await photo('2024/trip/b.jpg', 2);
    await writeFile(path.join(root, '2024/clip.mov'), 'not really a video');
    await writeFile(path.join(root, 'notes.txt'), 'hello');
    await writeFile(path.join(root, 'IMG_9.CR3'), 'raw');
    await writeFile(path.join(root, 'fake.jpg'), 'this is not a jpeg');
    await mkdir(path.join(root, '@eaDir'));
    await photo('@eaDir/thumb.jpg', 3);
    await photo('.hidden/x.jpg', 4);

    const run = await scan();
    expect(run.status, run.error ?? '').toBe('completed');
    expect(run.counters).toMatchObject({ new: 2, ignored: { video: 1, raw: 1, other: 1 } });

    const all = await db.select().from(items);
    expect(all).toHaveLength(2);
    expect(all.every((i) => i.inbox)).toBe(true);

    const a = await fileAt('2024/a.jpg');
    const ia = await itemOf(a!.itemId);
    expect(ia.effSortAt?.toISOString()).toBe('2024-06-01T08:00:00.000Z');
    expect(ia.effLocalDate).toBe('2024-06-01');
    expect(ia.effLat).toBeCloseTo(35.658, 2);
    // No date in the file: undated, not given an invented date (D3.3).
    const ib = await itemOf((await fileAt('2024/trip/b.jpg'))!.itemId);
    expect(ib.effSortAt).toBeNull();

    const folderPaths = (await db.select({ p: folders.path }).from(folders)).map((f) => f.p).sort();
    expect(folderPaths).toEqual(['', '2024', '2024/trip']);
    expect((await events('added')).length).toBe(2);
  });

  it('works on a read-only folder (D2.1)', async () => {
    await photo('a.jpg', 1);
    await chmod(root, 0o555);
    const run = await scan();
    expect(run.status, run.error ?? '').toBe('completed');
  });

  it('a rescan of an unchanged library reads no file again', async () => {
    await photo('a.jpg', 1);
    await photo('b.jpg', 2);
    await scan();
    hashReads = 0;
    const run = await scan();
    expect(run.status).toBe('completed');
    expect(hashReads).toBe(0);
    expect(run.counters).toMatchObject({ new: 0, missing: 0 });
  });

  it('changed in place: same item, curation kept, extracted refreshed, change logged', async () => {
    await photo('a.jpg', 1, { taken: '2020:01:01 00:00:00' });
    await scan();
    const before = (await fileAt('a.jpg'))!;
    await db
      .update(items)
      .set({ inbox: false, reviewedAt: new Date() })
      .where(eq(items.id, before.itemId));

    await photo('a.jpg', 99, { taken: '2021:05:05 12:00:00' });
    const run = await scan();
    expect(run.counters).toMatchObject({ changed: 1, new: 0 });
    const after = (await fileAt('a.jpg'))!;
    expect(after.itemId).toBe(before.itemId);
    expect(after.contentHash).not.toBe(before.contentHash);
    const item = await itemOf(before.itemId);
    expect(item.inbox).toBe(false);
    expect(item.reviewedAt).not.toBeNull();
    expect(item.effLocalDate).toBe('2021-05-05');
    expect((await events('changed'))[0]?.details).toMatchObject({ oldHash: before.contentHash });
  });

  it('moved or renamed: relinked to the same item', async () => {
    await photo('a.jpg', 1);
    await scan();
    const before = (await fileAt('a.jpg'))!;
    await mkdir(path.join(root, 'sorted'));
    await rename(path.join(root, 'a.jpg'), path.join(root, 'sorted/renamed.jpg'));

    const run = await scan();
    expect(run.counters).toMatchObject({ moved: 1, new: 0, missing: 0 });
    const after = (await allFiles())[0]!;
    expect(after.id).toBe(before.id);
    expect(after.path).toBe('sorted/renamed.jpg');
    expect(after.itemId).toBe(before.itemId);
    const [sorted] = await db.select().from(folders).where(eq(folders.path, 'sorted'));
    expect(after.folderId).toBe(sorted!.id);
  });

  it('missing: metadata kept; relinked automatically when the content reappears', async () => {
    await photo('a.jpg', 1);
    await scan();
    const f = (await fileAt('a.jpg'))!;
    const kept = await rm(path.join(root, 'a.jpg')).then(() => photo('keep.jpg', 2));
    void kept;

    let run = await scan();
    expect(run.counters).toMatchObject({ missing: 1 });
    expect((await fileAt('a.jpg'))!.missingSince).not.toBeNull();
    expect((await itemOf(f.itemId)).missing).toBe(true);

    await photo('elsewhere/back.jpg', 1);
    run = await scan();
    expect(run.counters).toMatchObject({ reappeared: 1, new: 0 });
    const back = (await fileAt('elsewhere/back.jpg'))!;
    expect(back.id).toBe(f.id);
    expect(back.missingSince).toBeNull();
    expect((await itemOf(f.itemId)).missing).toBe(false);
  });

  it('same content at several paths: one item; a present copy takes over when the first goes', async () => {
    await photo('a.jpg', 1);
    await scan();
    await mkdir(path.join(root, 'backup'));
    await copyFile(path.join(root, 'a.jpg'), path.join(root, 'backup/a.jpg'));
    let run = await scan();
    expect(run.counters).toMatchObject({ duplicate: 1, new: 0 });
    const both = await allFiles();
    expect(new Set(both.map((f) => f.itemId)).size).toBe(1);
    expect(both.map((f) => f.role).sort()).toEqual(['duplicate', 'primary']);

    await rm(path.join(root, 'a.jpg'));
    run = await scan();
    const copy = (await fileAt('backup/a.jpg'))!;
    expect(copy.role).toBe('primary');
    const item = await itemOf(copy.itemId);
    expect(item.primaryFileId).toBe(copy.id);
    expect(item.missing).toBe(false);
  });

  it('moved AND edited between scans: a new item, and the old one goes missing (known limitation)', async () => {
    await photo('a.jpg', 1);
    await scan();
    const old = (await fileAt('a.jpg'))!;
    await rm(path.join(root, 'a.jpg'));
    await photo('b.jpg', 2);
    const run = await scan();
    expect(run.counters).toMatchObject({ new: 1, missing: 1 });
    expect((await itemOf(old.itemId)).missing).toBe(true);
  });

  it('refuses to mark everything missing when the folder looks empty or is unavailable', async () => {
    await photo('a.jpg', 1);
    await scan();
    await rm(path.join(root, 'a.jpg'));
    let run = await scan();
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/empty/);
    expect((await fileAt('a.jpg'))!.missingSince).toBeNull();

    run = await scan({ source: createSource(path.join(root, 'not-mounted')) });
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/unavailable/);
  });

  it('can be paused and resumed without hashing anything twice', async () => {
    for (let i = 0; i < 230; i++) await photo(`many/${String(i).padStart(3, '0')}.jpg`, i + 1);
    const [run] = await db.insert(scanRuns).values({}).returning();
    const control = createScanControl(db, async () => {});
    hashReads = 0;
    let batches = 0;
    await runScan(
      deps({
        afterHashBatch: async () => {
          if (++batches === 1) await control.pause(run!.id);
        },
      }),
      run!.id,
    );
    let state = (await db.select().from(scanRuns).where(eq(scanRuns.id, run!.id)))[0]!;
    expect(state).toMatchObject({ status: 'paused', phase: 'hash' });
    expect(hashReads).toBe(200);
    expect(await db.select().from(items)).toHaveLength(0);

    expect(await control.resume(run!.id)).toBe('ok');
    await runScan(deps(), run!.id);
    state = (await db.select().from(scanRuns).where(eq(scanRuns.id, run!.id)))[0]!;
    expect(state.status).toBe('completed');
    expect(hashReads).toBe(230);
    expect(await db.select().from(items)).toHaveLength(230);
  }, 60_000);

  it('a cancelled scan leaves the library as it was', async () => {
    await photo('a.jpg', 1);
    await scan();
    await rm(path.join(root, 'a.jpg'));
    await photo('b.jpg', 2);
    const [run] = await db.insert(scanRuns).values({}).returning();
    const control = createScanControl(db, async () => {});
    await runScan(
      deps({ afterHashBatch: async () => void (await control.cancel(run!.id)) }),
      run!.id,
    );
    expect((await db.select().from(scanRuns).where(eq(scanRuns.id, run!.id)))[0]!.status).toBe(
      'cancelled',
    );
    expect((await fileAt('a.jpg'))!.missingSince).toBeNull();
    expect(await fileAt('b.jpg')).toBeUndefined();
  });

  it('only one scan can be active at a time', async () => {
    const control = createScanControl(db, async () => {});
    const first = await control.start();
    expect('id' in first).toBe(true);
    expect(await control.start()).toEqual({ activeId: (first as { id: string }).id });
  });
});

describe('thumbnails and previews', () => {
  it('apply the orientation and strip all metadata, including GPS (D2.6, D6.4)', async () => {
    await photo('rotated.jpg', 1, { orientation: 6, gps: true, taken: '2024:01:01 00:00:00' });
    await scan();
    const [hash] = await pendingDerivativeHashes(db);
    await generateDerivatives(db, originals, blob, hash!);

    const rows = await db.select().from(derivatives).where(eq(derivatives.contentHash, hash!));
    expect(rows.map((r) => [r.kind, r.status]).sort()).toEqual([
      ['preview', 'ready'],
      ['thumb', 'ready'],
    ]);
    for (const kind of Object.keys(DERIVATIVE_SPECS) as (keyof typeof DERIVATIVE_SPECS)[]) {
      const meta = await sharp(
        await blob.getBuffer(keys.derived(TEST_LIBRARY_ID, hash!, kind)),
      ).metadata();
      expect([meta.width, meta.height]).toEqual([20, 40]); // 40x20 rotated 90°
      expect(meta.exif).toBeUndefined();
      expect(meta.format).toBe('webp');
    }
    // Queued once only.
    expect(await pendingDerivativeHashes(db)).toEqual([]);
  });

  it('records a failure instead of crashing on a corrupt image', async () => {
    await photo('ok.jpg', 1);
    await scan();
    const [hash] = await pendingDerivativeHashes(db);
    // Corrupt the file after indexing (keeps size, breaks the content).
    await writeFile(path.join(root, 'ok.jpg'), Buffer.alloc(800, 0));
    await expect(generateDerivatives(db, originals, blob, hash!)).rejects.toThrow();
    const rows = await db.select().from(derivatives).where(eq(derivatives.contentHash, hash!));
    expect(rows.every((r) => r.status === 'failed' && r.error)).toBe(true);
  });
});
