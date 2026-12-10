import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { attachFolder, CommandError } from '../../src/admin/commands.ts';
import { createSessionStore } from '../../src/auth/sessions.ts';
import {
  missingOriginals,
  protectOriginals,
  restoreOriginals,
} from '../../src/backups/protection.ts';
import { loadConfig } from '../../src/config.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { createOriginals } from '../../src/library/originals.ts';
import { processUpload } from '../../src/library/uploads.ts';
import { buildServerApp } from '../../src/server-app.ts';
import { keys } from '../../src/storage/blob-store.ts';
import { originalStoreFor } from '../../src/storage/originals-config.ts';
import { fakeOidc } from '../helpers.ts';
import { testS3, testStores } from './storage.ts';

/**
 * Uploads kept in the originals folder (ADR-0014): sent from the browser a file at a time,
 * stored at their paths under Uploads/<library>/, processed from disk, resumable, backed up to
 * the backup bucket and restored from it. Against the API as it runs (buildServerApp).
 */
const ownerUrl = inject('testDatabaseUrl');
const appUrl = inject('appTestDatabaseUrl');
const owner = createDb(ownerUrl);
const appDb = createDb(appUrl);
const lib = scopedDb();
const metadata = createMetadataReader(2);
const { blob, backups } = testStores();
const L = randomUUID();
const ed = randomUUID(); // editor
const vi = randomUUID(); // viewer
const root = await mkdtemp(path.join(os.tmpdir(), 'photos-root-'));
const s3 = testS3().main;
const config = loadConfig({
  ...process.env,
  DATABASE_URL: appUrl,
  DATABASE_ADMIN_URL: ownerUrl,
  OIDC_ISSUER: 'https://idp.test/',
  OIDC_CLIENT_ID: 'folder',
  OIDC_CLIENT_SECRET: 'folder-secret',
  PUBLIC_URL: 'http://localhost',
  PHOTOS_SOURCE_DIR: root,
  ORIGINALS_STORE: 'folder',
  S3_ENDPOINT: s3.endpoint ?? '',
  S3_REGION: s3.region,
  S3_BUCKET: s3.bucket,
  S3_ACCESS_KEY_ID: s3.accessKeyId,
  S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
  S3_FORCE_PATH_STYLE: String(s3.forcePathStyle),
});
const store = originalStoreFor(config, blob);
const queued: string[] = [];
const app = await buildServerApp(
  config,
  {
    db: appDb.db,
    pool: appDb.pool,
    boss: {
      send: async (_q: string, data: { uploadId?: string }) => {
        if (data.uploadId) queued.push(data.uploadId);
        return null;
      },
      insert: async () => {},
    } as never,
  },
  { oidc: fakeOidc(), logger: false },
);
const H = { host: 'localhost', origin: 'http://localhost' };
let editor = '';
let viewer = '';
const inL = <T>(fn: () => Promise<T>) => withLibrary(appDb.pool, L, null, fn);

const RUN = Math.random();
const jpeg = (seed: number) =>
  sharp({
    create: {
      width: 20,
      height: 12,
      channels: 3,
      background: { r: Math.floor((seed * 31 + RUN * 1e6) % 256), g: seed % 256, b: 9 },
    },
  })
    .jpeg()
    .toBuffer();
const put = (p: string, body: Buffer, cookie = editor) =>
  app.inject({
    method: 'PUT',
    url: `/api/libraries/${L}/uploads/file?path=${encodeURIComponent(p)}`,
    headers: { cookie, ...H, 'content-type': 'application/octet-stream' },
    payload: body,
  });
const onDisk = (p: string) => path.join(root, 'Uploads', L, p);

beforeAll(async () => {
  await owner.db.execute(sql`insert into accounts (id, email, name) values
    (${ed}, ${`ed-${L}@example.com`}, 'Ed'), (${vi}, ${`vi-${L}@example.com`}, 'Vi')`);
  await owner.db
    .execute(sql`insert into libraries (id, name, status, approved_at, created_by_account_id)
    values (${L}, 'Folder uploads', 'approved', now(), ${ed})`);
  await owner.db.execute(sql`insert into memberships (library_id, account_id, role) values
    (${L}, ${ed}, 'editor'), (${L}, ${vi}, 'viewer')`);
  await owner.db.execute(sql`insert into sources (library_id, kind, name) values
    (${L}, 'upload', 'Uploads')`);
  const sessions = createSessionStore(appDb.db);
  editor = `photos_session=${(await sessions.create({ accountId: ed })).token}`;
  viewer = `photos_session=${(await sessions.create({ accountId: vi })).token}`;
});

afterAll(async () => {
  await owner.db.execute(sql`delete from libraries where id = ${L}`);
  await owner.db.execute(sql`delete from accounts where id in (${ed}, ${vi})`);
  await app.close();
  await metadata.close();
  await rm(root, { recursive: true, force: true });
  await owner.pool.end();
  await appDb.pool.end();
});

describe('uploading a folder into the originals folder (D14.1, D14.4)', () => {
  it('stores each file at its path under Uploads/<library>, and processes it from disk', async () => {
    const a = await jpeg(1);
    const res = await put('Trip 2024/Day 1/a.jpg', a);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ status: 'created', kind: 'photo' });
    expect(await readFile(onDisk('Trip 2024/Day 1/a.jpg'))).toEqual(a);
    // Nothing went to the bucket.
    const hash = (
      await owner.db.execute<{ h: string }>(
        sql`select content_hash as h from uploads where library_id = ${L}`,
      )
    ).rows[0]!.h;
    expect(await blob.head(keys.original(L, hash))).toBeNull();

    const originals = createOriginals(lib, store, root, 'Uploads');
    await inL(() =>
      processUpload(
        {
          db: lib,
          originals,
          metadata,
          defaultZone: async () => 'UTC',
          queueDerivatives: async () => {},
        },
        queued.at(-1)!,
      ),
    );
    const items = await owner.db.execute<{ inbox: boolean }>(
      sql`select i.inbox from items i where i.library_id = ${L}`,
    );
    expect(items.rows).toEqual([{ inbox: true }]);
    const folders = await owner.db.execute<{ path: string }>(
      sql`select path from folders where library_id = ${L} and path <> '' order by path`,
    );
    expect(folders.rows.map((r) => r.path)).toEqual(['Trip 2024', 'Trip 2024/Day 1']);
  });

  it('never replaces a stored file; the same file again changes nothing', async () => {
    const b = await jpeg(2);
    expect((await put('Trip 2024/b.jpg', b)).statusCode).toBe(201);
    const again = await put('Trip 2024/b.jpg', b);
    expect(again.json()).toEqual({ status: 'unchanged', kind: 'photo' });
    const other = await put('Trip 2024/b.jpg', await jpeg(3));
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBe('exists');
    expect(await readFile(onDisk('Trip 2024/b.jpg'))).toEqual(b);
  });

  it('refuses non-photos and bad paths, writing nothing', async () => {
    const txt = await put('Trip 2024/notes.txt', Buffer.from('not a photo'));
    expect(txt.statusCode).toBe(415);
    const bad = await put('../escape.jpg', await jpeg(4));
    expect(bad.statusCode).toBe(400);
    await expect(readFile(onDisk('Trip 2024/notes.txt'))).rejects.toThrow();
    expect(await readdir(root)).toEqual(['Uploads']);
    expect(await readdir(path.join(root, 'Uploads', '.staging'))).toEqual([]);
  });

  it('says which files are already stored, so an interrupted upload continues', async () => {
    const a = await readFile(onDisk('Trip 2024/Day 1/a.jpg'));
    const res = await app.inject({
      method: 'POST',
      url: `/api/libraries/${L}/uploads/check`,
      headers: { cookie: editor, ...H },
      payload: {
        files: [
          { path: 'Trip 2024/Day 1/a.jpg', size: a.length },
          { path: 'Trip 2024/b.jpg', size: 1 },
          { path: 'Trip 2024/new.jpg', size: 10 },
        ],
      },
    });
    expect(res.json()).toEqual({ stored: ['Trip 2024/Day 1/a.jpg'], taken: ['Trip 2024/b.jpg'] });
  });

  it('viewers cannot upload', async () => {
    const res = await put('v.jpg', await jpeg(5), viewer);
    expect(res.statusCode).toBe(403);
    await expect(readFile(onDisk('v.jpg'))).rejects.toThrow();
  });

  it('the uploads folder cannot be attached as an indexed folder (D14.2)', async () => {
    for (const p of ['Uploads', `Uploads/${L}`]) {
      await expect(attachFolder(owner.db, L, p, async () => true, 'Uploads')).rejects.toThrow(
        CommandError,
      );
    }
  });
});

describe('protecting uploads in the originals folder (D14.5)', () => {
  it('copies them to the backup bucket, and restore puts back what went missing', async () => {
    const p = await protectOriginals(owner.db, 'copy', blob, backups, store);
    expect(p.status, p.detail).toBe('copied');
    const rows = (
      await owner.db.execute<{ h: string; path: string }>(
        sql`select content_hash as h, path from uploads where library_id = ${L} and status <> 'failed'`,
      )
    ).rows;
    for (const r of rows) expect(await backups.head(keys.original(L, r.h))).not.toBeNull();
    // A second run copies nothing new.
    expect((await protectOriginals(owner.db, 'copy', blob, backups, store)).copied).toBe(0);

    const lost = 'Trip 2024/b.jpg';
    const bytes = await readFile(onDisk(lost));
    await unlink(onDisk(lost));
    expect(await missingOriginals(owner.db, store)).toContain(`${L}/${lost}`);
    const r = await restoreOriginals(owner.db, store, backups);
    expect(r.failed).toEqual([]);
    expect(await readFile(onDisk(lost))).toEqual(bytes);
    expect((await missingOriginals(owner.db, store)).filter((m) => m.startsWith(L))).toEqual([]);
  });
});
