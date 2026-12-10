import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { attachFolder, CommandError } from '../../src/admin/commands.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createLibraryApi } from '../../src/library/api.ts';
import { generateDerivatives, pendingDerivativeHashes } from '../../src/library/derive.ts';
import { createMetadataReader, type MetadataReader } from '../../src/library/extract.ts';
import { createOriginals } from '../../src/library/originals.ts';
import {
  acceptUpload,
  normalizeUploadPath,
  processUpload,
  retryUploads,
  UploadRefused,
} from '../../src/library/uploads.ts';
import { keys } from '../../src/storage/blob-store.ts';
import { OTHER_LIBRARY_ID, TEST_LIBRARY_ID } from './ids.ts';
import { testStores } from './storage.ts';
import { s3OriginalStore } from '../../src/storage/original-store.ts';

/**
 * Uploads (ADR-0012 D12.3–D12.6) and quotas (ADR-0010 D10.4), as the app role in each
 * library's scope, with real object storage.
 */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const { blob } = testStores();
const store = s3OriginalStore(blob);
const metadata = createMetadataReader(2);
const originals = createOriginals(lib, store, os.tmpdir(), 'Uploads');
const inA = <T>(fn: () => Promise<T>) => withLibrary(app.pool, TEST_LIBRARY_ID, null, fn);
const inB = <T>(fn: () => Promise<T>) => withLibrary(app.pool, OTHER_LIBRARY_ID, null, fn);

let queued: string[] = [];
const deps = { db: lib, store, enqueue: async (id: string) => void queued.push(id) };
const processDeps = (reader: MetadataReader = metadata) => ({
  db: lib,
  originals,
  metadata: reader,
  defaultZone: async () => 'UTC',
  queueDerivatives: async () => {},
});

/** A small JPEG; a random run tag keeps contents new to the bucket on every test run. */
const RUN = Math.random();
async function jpeg(seed: number, taken?: string): Promise<Buffer> {
  const v = Math.floor((seed * 7919 + RUN * 1e6) % 256);
  return sharp({
    create: {
      width: 24,
      height: 16,
      channels: 3,
      background: { r: v, g: (v * 3) % 256, b: seed % 256 },
    },
  })
    .jpeg()
    .withExifMerge({ IFD0: { Make: 'UploadCam' }, IFD2: taken ? { DateTimeOriginal: taken } : {} })
    .toBuffer();
}
const upload = (p: string, body: Buffer) =>
  acceptUpload(deps, { path: p, body: Readable.from([body]) });
const used = async (id: string) =>
  Number(
    (
      await owner.db.execute<{ u: string }>(
        sql`select used_bytes as u from libraries where id = ${id}`,
      )
    ).rows[0]!.u,
  );
const count = async (table: string, where = sql`true`) =>
  (
    await owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(table)} where ${where}`,
    )
  ).rows[0]!.n;

beforeEach(async () => {
  queued = [];
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, file_events, derivatives, uploads cascade`,
  );
  await owner.db.execute(sql`delete from sources where kind = 'folder'`);
  await owner.db.execute(sql`update libraries set used_bytes = 0, quota_bytes = null`);
});
afterAll(async () => {
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

describe('accepting uploads', () => {
  it('stores a photo for good, counts it, and processes it into an Inbox item with thumbnails', async () => {
    const body = await jpeg(1, '2024:05:06 07:08:09');
    const r = await inA(() => upload('/2024/IMG_0001.JPG', body));
    expect(r).toMatchObject({ status: 'created', kind: 'photo' });
    expect(queued).toEqual([r.uploadId]);
    expect(await used(TEST_LIBRARY_ID)).toBe(body.length);

    const [u] = (
      await owner.db.execute<{ content_hash: string; path: string; status: string }>(
        sql`select content_hash, path, status from uploads`,
      )
    ).rows;
    expect(u).toMatchObject({ path: '2024/IMG_0001.JPG', status: 'pending' });
    const stored = await blob.getBuffer(keys.original(TEST_LIBRARY_ID, u!.content_hash));
    expect(stored.equals(body)).toBe(true);

    await inA(() => processUpload(processDeps(), r.uploadId));
    const item = (
      await owner.db.execute<{ inbox: boolean; eff_local_date: string; status: string }>(
        sql`select i.inbox, i.eff_local_date::text, u.status
            from items i join files f on f.item_id = i.id join uploads u on u.file_id = f.id`,
      )
    ).rows;
    expect(item).toEqual([{ inbox: true, eff_local_date: '2024-05-06', status: 'done' }]);
    // The Folders view shows the upload's folders under the upload source (D12.1).
    expect(await count('folders', sql`path = '2024'`)).toBe(1);

    const hashes = await inA(() => pendingDerivativeHashes(lib));
    expect(hashes).toEqual([u!.content_hash]);
    await inA(() => generateDerivatives(lib, originals, blob, u!.content_hash));
    expect(await count('derivatives', sql`status = 'ready'`)).toBe(2);
    expect(await blob.head(keys.derived(TEST_LIBRARY_ID, u!.content_hash, 'thumb'))).not.toBeNull();
  });

  it('a second copy at another path is a duplicate file, not a new item, and not counted again', async () => {
    const body = await jpeg(2);
    const first = await inA(() => upload('a.jpg', body));
    const second = await inA(() => upload('backup/a-copy.jpg', body));
    expect(second.status).toBe('created');
    expect(await used(TEST_LIBRARY_ID)).toBe(body.length);
    await inA(() => processUpload(processDeps(), first.uploadId));
    await inA(() => processUpload(processDeps(), second.uploadId));
    expect(await count('items')).toBe(1);
    expect(await count('files', sql`role = 'duplicate'`)).toBe(1);
  });

  it('the same path takes the same content again, and refuses to replace it with other content', async () => {
    const body = await jpeg(3);
    const first = await inA(() => upload('same.jpg', body));
    expect(await inA(() => upload('same.jpg', body))).toEqual({ ...first, status: 'unchanged' });
    const err = await inA(() => upload('same.jpg', Buffer.concat([body, Buffer.from([0])]))).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UploadRefused);
    expect((err as UploadRefused).reason).toBe('exists');
    expect(await count('uploads')).toBe(1);
    expect(await used(TEST_LIBRARY_ID)).toBe(body.length);
  });

  it('keeps and counts videos without showing them (D12.6), and refuses other files', async () => {
    const mov = Buffer.concat([
      Buffer.from([0, 0, 0, 0x18]),
      Buffer.from('ftypqt  '),
      Buffer.alloc(64, 7),
    ]);
    const r = await inA(() => upload('clip.MOV', mov));
    expect(r).toMatchObject({ status: 'created', kind: 'video' });
    expect(queued).toEqual([]);
    expect(await used(TEST_LIBRARY_ID)).toBe(mov.length);
    expect(await count('uploads', sql`status = 'kept'`)).toBe(1);
    expect(await count('items')).toBe(0);

    for (const [name, body] of [
      ['notes.txt', Buffer.from('hello')],
      ['fake.mov', Buffer.from('not really a video at all')],
      ['empty.jpg', Buffer.alloc(0)],
    ] as const) {
      const e = await inA(() => upload(name, body)).catch((x: unknown) => x);
      expect((e as UploadRefused).reason, name).toBe('unsupported');
    }
    expect(await count('uploads')).toBe(1);
  });

  it('refuses names that could escape or hide', async () => {
    for (const bad of ['', '/', '../x.jpg', 'a/../../x.jpg', '.hidden.jpg', 'a/.git/x.jpg']) {
      expect(normalizeUploadPath(bad), bad).toBeNull();
    }
    expect(normalizeUploadPath('\\\\DCIM\\\\100APPLE//IMG.HEIC')).toBe('DCIM/100APPLE/IMG.HEIC');
  });
});

describe('quotas (D10.4)', () => {
  it('refuses an upload past the quota, leaving no original, no upload and no item', async () => {
    const small = await jpeg(4);
    const big = await jpeg(5);
    await owner.db.execute(
      sql`update libraries set quota_bytes = ${small.length + 10} where id = ${TEST_LIBRARY_ID}`,
    );
    await inA(() => upload('small.jpg', small));
    const before = new Set<string>();
    for await (const o of blob.list('staging/')) before.add(o.key);

    const e = await inA(() => upload('big.jpg', big)).catch((x: unknown) => x);
    expect((e as UploadRefused).reason).toBe('quota');
    expect(await used(TEST_LIBRARY_ID)).toBe(small.length);
    expect(await count('uploads')).toBe(1);
    const bigHash = (await import('node:crypto')).createHash('sha256').update(big).digest('hex');
    expect(await blob.head(keys.original(TEST_LIBRARY_ID, bigHash))).toBeNull();
    const after: string[] = [];
    for await (const o of blob.list('staging/')) if (!before.has(o.key)) after.push(o.key);
    expect(after).toEqual([]);
  });

  it('counts concurrent uploads exactly', async () => {
    const bodies = await Promise.all([10, 11, 12, 13, 14, 15].map((s) => jpeg(s)));
    // Two copies of the first one race too: it's counted once.
    await Promise.all([
      ...bodies.map((b, i) => inA(() => upload(`c/${i}.jpg`, b))),
      inA(() => upload('c/again.jpg', bodies[0]!)),
    ]);
    expect(await used(TEST_LIBRARY_ID)).toBe(bodies.reduce((n, b) => n + b.length, 0));
  });

  it('the same file in two libraries is stored twice and counted twice (D10.5)', async () => {
    const body = await jpeg(20);
    await inA(() => upload('shared.jpg', body));
    await inB(() => upload('shared.jpg', body));
    expect(await used(TEST_LIBRARY_ID)).toBe(body.length);
    expect(await used(OTHER_LIBRARY_ID)).toBe(body.length);
    const hash = (await import('node:crypto')).createHash('sha256').update(body).digest('hex');
    expect(await blob.head(keys.original(TEST_LIBRARY_ID, hash))).not.toBeNull();
    expect(await blob.head(keys.original(OTHER_LIBRARY_ID, hash))).not.toBeNull();
    // Each library sees only its own upload.
    expect(
      await inA(() => lib.execute(sql`select 1 from uploads`)).then((r) => r.rows.length),
    ).toBe(1);
  });
});

describe('processing failures (D12.4)', () => {
  it('keeps the original, records the error, and processes again on retry', async () => {
    const body = await jpeg(30);
    const r = await inA(() => upload('fails.jpg', body));
    const broken: MetadataReader = {
      read: async () => {
        throw new Error('exiftool crashed');
      },
      close: async () => {},
    };
    await inA(() => processUpload(processDeps(broken), r.uploadId));
    const [u] = (
      await owner.db.execute<{ status: string; error: string; attempts: number }>(
        sql`select status, error, attempts from uploads`,
      )
    ).rows;
    expect(u).toEqual({ status: 'failed', error: 'exiftool crashed', attempts: 1 });
    expect(await count('items')).toBe(0);

    expect(await inA(() => retryUploads(lib))).toEqual([r.uploadId]);
    await inA(() => processUpload(processDeps(), r.uploadId));
    expect(await count('uploads', sql`status = 'done'`)).toBe(1);
    expect(await count('items')).toBe(1);
  });
});

describe('attaching folders (D12.1)', () => {
  it('one folder per library, never shared or nested across libraries; scanning needs one', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'photos-root-'));
    try {
      const readable = async () => true;
      const base = path.basename(root);
      await attachFolder(owner.db, TEST_LIBRARY_ID, `${base}/family`, readable);
      await expect(
        attachFolder(owner.db, TEST_LIBRARY_ID, `${base}/other`, readable),
      ).rejects.toThrow(/already has a folder/);
      for (const clash of [`${base}/family`, `${base}/family/2024`, base, '']) {
        await expect(
          attachFolder(owner.db, OTHER_LIBRARY_ID, clash, readable),
          clash,
        ).rejects.toThrow(CommandError);
      }
      await expect(attachFolder(owner.db, OTHER_LIBRARY_ID, '../etc', readable)).rejects.toThrow(
        /inside the photos root/,
      );
      await expect(
        attachFolder(owner.db, OTHER_LIBRARY_ID, `${base}/missing`, async () => false),
      ).rejects.toThrow(/can't be read/);
      await attachFolder(owner.db, OTHER_LIBRARY_ID, `${base}/work`, readable);

      // A library without a folder has nothing to scan.
      await owner.db.execute(
        sql`delete from sources where library_id = ${OTHER_LIBRARY_ID} and kind = 'folder'`,
      );
      const api = createLibraryApi(
        lib,
        { send: async () => null, insert: async () => {} } as never,
        blob,
      );
      expect(await inB(() => api.startScan())).toEqual({ noFolder: true });
      expect(await inA(() => api.startScan())).toHaveProperty('id');
    } finally {
      await owner.db.execute(sql`delete from scan_runs`);
      await rm(root, { recursive: true, force: true });
    }
  });
});
