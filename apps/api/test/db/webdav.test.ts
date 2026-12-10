import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import os from 'node:os';
import { Readable } from 'node:stream';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withAccount, withLibrary } from '../../src/db/scope.ts';
import {
  createDevicePasswordService,
  folderNameFor,
  verifyDevicePassword,
} from '../../src/devices/device-passwords.ts';
import { buildTestApp } from '../helpers.ts';
import { testStores } from './storage.ts';
import { s3OriginalStore } from '../../src/storage/original-store.ts';

/**
 * Phone backup (ADR-0011 D11.4, ADR-0012 D12.3; plan M8): device passwords and the WebDAV
 * method table, as the app role against real Postgres and object storage.
 */
const owner = createDb(inject('testDatabaseUrl'));
const appDb = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const { blob } = testStores();
const service = createDevicePasswordService(lib);
const LIB = randomUUID();
const OTHER = randomUUID();
const kim = randomUUID();
const sam = randomUUID();
let queued: string[] = [];

const built = await buildTestApp({
  devices: {
    devicePasswords: service,
    dav: {
      db: lib,
      store: s3OriginalStore(blob),
      verify: (id, secret) => verifyDevicePassword(appDb.pool, id, secret),
      inLibrary: (g, fn) => withLibrary(appDb.pool, g.libraryId, g.accountId, fn),
      enqueue: async (id) => void queued.push(id),
      maxFailures: 5,
    },
  },
});
const app = built.app;

const asAccount = <T>(id: string, fn: () => Promise<T>) => withAccount(appDb.pool, id, fn);
const auth = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
type Creds = { username: string; password: string; folderName: string };
async function newDevice(account: string, label: string, libraryId = LIB): Promise<Creds> {
  const c = await asAccount(account, () => service.create({ label, libraryId }));
  if (!c) throw new Error('not created');
  return { username: c.id, password: c.password, folderName: c.folderName };
}
const dav = (c: Creds, method: string, url: string, extra: Record<string, unknown> = {}) =>
  app.inject({
    method: method as 'GET',
    url,
    ...extra,
    headers: { authorization: auth(c.username, c.password), ...(extra.headers as object) },
  });

const RUN = Math.random();
const jpeg = (seed: number) =>
  sharp({
    create: {
      width: 20,
      height: 12,
      channels: 3,
      background: { r: (seed * 40) % 256, g: Math.floor(RUN * 255), b: (seed * 90) % 256 },
    },
  })
    .jpeg()
    .toBuffer();
const movHead = () => {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(32, 0);
  b.write('ftypqt  ', 4, 'latin1');
  return b;
};

beforeAll(async () => {
  await owner.db.execute(sql`insert into accounts (id, email, name) values
    (${kim}, 'kim@example.com', 'Kim'), (${sam}, 'sam@example.com', 'Sam')`);
  await owner.db
    .execute(sql`insert into libraries (id, name, status, approved_at, created_by_account_id)
    values (${LIB}, 'Backup library', 'approved', now(), ${kim}),
           (${OTHER}, 'Elsewhere', 'approved', now(), ${sam})`);
  await owner.db.execute(sql`insert into memberships (library_id, account_id, role) values
    (${LIB}, ${kim}, 'admin'), (${LIB}, ${sam}, 'editor'), (${OTHER}, ${sam}, 'admin')`);
  await owner.db.execute(sql`insert into sources (library_id, kind, name) values
    (${LIB}, 'upload', 'Uploads'), (${OTHER}, 'upload', 'Uploads')`);
});
afterAll(async () => {
  await owner.db.execute(sql`delete from libraries where id in (${LIB}, ${OTHER})`);
  await owner.db.execute(sql`delete from accounts where id in (${kim}, ${sam})`);
  await app.close();
  await owner.pool.end();
  await appDb.pool.end();
});

describe('device passwords (D11.4)', () => {
  it('names folders after labels, keeping active devices apart', async () => {
    expect(folderNameFor('Kim’s iPhone 15!')).toBe('Kims-iPhone-15');
    expect(folderNameFor('📱')).toBe('Device');
    const a = await newDevice(kim, 'Shared iPad');
    const b = await newDevice(sam, 'Shared iPad');
    expect([a.folderName, b.folderName]).toEqual(['Shared-iPad', 'Shared-iPad-2']);
    expect(a.username).toMatch(/^dp_[a-z2-7]{10}$/);
    expect(a.password).toHaveLength(52);
  });

  it('stores only a hash, lists only your own, and shows no secret', async () => {
    const c = await newDevice(kim, 'Listed phone');
    const row = (
      await owner.db.execute<{ secret_hash: string }>(
        sql`select secret_hash from device_passwords where id = ${c.username}`,
      )
    ).rows[0]!;
    expect(row.secret_hash).not.toContain(c.password);
    expect(row.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    const mine = await asAccount(kim, () => service.list());
    const theirs = await asAccount(sam, () => service.list());
    expect(mine.map((d) => d.id)).toContain(c.username);
    expect(theirs.map((d) => d.id)).not.toContain(c.username);
    expect(mine.find((d) => d.id === c.username)).toMatchObject({ libraryName: 'Backup library' });
    expect(JSON.stringify(mine)).not.toContain(c.password);
    // Revoking another account's password does nothing.
    expect(await asAccount(sam, () => service.revoke(c.username))).toBe(false);
  });

  it('is only for libraries where the account is an editor or admin', async () => {
    await owner.db.execute(
      sql`insert into memberships (library_id, account_id, role) values (${OTHER}, ${kim}, 'viewer')`,
    );
    expect(await asAccount(kim, () => service.create({ label: 'x', libraryId: OTHER }))).toBeNull();
    expect(
      await asAccount(kim, () => service.create({ label: 'x', libraryId: randomUUID() })),
    ).toBeNull();
    await owner.db.execute(
      sql`delete from memberships where library_id = ${OTHER} and account_id = ${kim}`,
    );
  });
});

describe('WebDAV sign-in', () => {
  it('asks for credentials, refuses wrong ones, and slows down guessing', async () => {
    const c = await newDevice(kim, 'Auth phone');
    const none = await app.inject({ method: 'PROPFIND', url: '/dav/', remoteAddress: '10.9.0.1' });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toContain('Basic');
    const codes = [];
    for (let i = 0; i < 6; i++) {
      codes.push(
        (
          await app.inject({
            method: 'PROPFIND',
            url: '/dav/',
            remoteAddress: '10.9.0.2',
            headers: { authorization: auth(c.username, 'wrong'), depth: '0' },
          })
        ).statusCode,
      );
    }
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    // A device password can't sign in to the web app or the API.
    const api = await app.inject({
      url: '/api/me',
      headers: { authorization: auth(c.username, c.password) },
    });
    expect(api.statusCode).toBe(401);
  });

  it('stops working at once when revoked, demoted, removed or disabled', async () => {
    const check = async (c: Creds) =>
      (await dav(c, 'PROPFIND', '/dav/', { headers: { depth: '0' } })).statusCode;

    const revoked = await newDevice(sam, 'Revoked');
    expect(await check(revoked)).toBe(207);
    await asAccount(sam, () => service.revoke(revoked.username));
    expect(await check(revoked)).toBe(401);

    const demoted = await newDevice(sam, 'Demoted');
    await owner.db.execute(
      sql`update memberships set role = 'viewer' where library_id = ${LIB} and account_id = ${sam}`,
    );
    expect(await check(demoted)).toBe(401);
    await owner.db.execute(
      sql`update memberships set role = 'editor' where library_id = ${LIB} and account_id = ${sam}`,
    );
    expect(await check(demoted)).toBe(207);

    await owner.db.execute(
      sql`delete from memberships where library_id = ${LIB} and account_id = ${sam}`,
    );
    expect(await check(demoted)).toBe(401);
    await owner.db.execute(
      sql`insert into memberships (library_id, account_id, role) values (${LIB}, ${sam}, 'editor')`,
    );

    await owner.db.execute(sql`update accounts set disabled_at = now() where id = ${sam}`);
    expect(await check(demoted)).toBe(401);
    await owner.db.execute(sql`update accounts set disabled_at = null where id = ${sam}`);
    expect(await check(demoted)).toBe(207);

    const used = await owner.db.execute<{ t: Date | null }>(
      sql`select last_used_at as t from device_passwords where id = ${demoted.username}`,
    );
    expect(used.rows[0]!.t).not.toBeNull();
  });
});

describe('WebDAV methods (M8)', () => {
  it('answers OPTIONS with its DAV classes', async () => {
    const r = await app.inject({ method: 'OPTIONS', url: '/dav/' });
    expect(r.statusCode).toBe(200);
    expect(r.headers.dav).toBe('1, 2');
    expect(r.headers.allow).toContain('PROPFIND');
  });

  it('uploads, lists and refuses everything that would change or read an original', async () => {
    queued = [];
    const c = await newDevice(kim, 'Method phone');
    const photo = await jpeg(1);

    expect((await dav(c, 'MKCOL', '/dav/2024')).statusCode).toBe(201);
    expect((await dav(c, 'MKCOL', '/dav/2024')).statusCode).toBe(201);
    const put = await dav(c, 'PUT', '/dav/2024/IMG_0001.JPG', { payload: photo });
    expect(put.statusCode).toBe(201);
    expect(queued).toHaveLength(1);

    // Re-sending is harmless; different content at the same path is refused (D12.2).
    expect((await dav(c, 'PUT', '/dav/2024/IMG_0001.JPG', { payload: photo })).statusCode).toBe(
      204,
    );
    expect(
      (await dav(c, 'PUT', '/dav/2024/IMG_0001.JPG', { payload: await jpeg(2) })).statusCode,
    ).toBe(403);
    // The same content under another name adds no new content (it's processed as a duplicate).
    const before = await owner.db.execute<{ u: string }>(
      sql`select used_bytes as u from libraries where id = ${LIB}`,
    );
    expect((await dav(c, 'PUT', '/dav/2024/copy.jpg', { payload: photo })).statusCode).toBe(201);
    const after = await owner.db.execute<{ u: string }>(
      sql`select used_bytes as u from libraries where id = ${LIB}`,
    );
    expect(after.rows[0]!.u).toBe(before.rows[0]!.u);

    // Videos are kept; other files are refused.
    expect(
      (
        await dav(c, 'PUT', '/dav/clip.mov', {
          payload: Buffer.concat([movHead(), Buffer.alloc(500)]),
        })
      ).statusCode,
    ).toBe(201);
    expect((await dav(c, 'PUT', '/dav/notes.txt', { payload: 'hello' })).statusCode).toBe(415);

    const root = await dav(c, 'PROPFIND', '/dav/', { headers: { depth: '1' } });
    expect(root.statusCode).toBe(207);
    expect(root.body).toContain('<d:href>/dav/</d:href>');
    expect(root.body).toContain('<d:href>/dav/2024/</d:href>');
    expect(root.body).toContain('<d:href>/dav/clip.mov</d:href>');
    expect(root.body).not.toContain('notes.txt');
    const dir = await dav(c, 'PROPFIND', '/dav/2024/', { headers: { depth: '1' } });
    expect(dir.body).toContain('<d:href>/dav/2024/IMG_0001.JPG</d:href>');
    expect(dir.body).toContain(`<d:getcontentlength>${photo.length}</d:getcontentlength>`);
    expect((await dav(c, 'PROPFIND', '/dav/', { headers: { depth: 'infinity' } })).statusCode).toBe(
      403,
    );
    expect((await dav(c, 'PROPFIND', '/dav/nope/', { headers: { depth: '0' } })).statusCode).toBe(
      404,
    );

    const head = await dav(c, 'HEAD', '/dav/2024/IMG_0001.JPG');
    expect(head.statusCode).toBe(200);
    expect(Number(head.headers['content-length'])).toBe(photo.length);
    expect(head.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);

    expect((await dav(c, 'GET', '/dav/2024/IMG_0001.JPG')).statusCode).toBe(403);
    expect((await dav(c, 'DELETE', '/dav/2024/IMG_0001.JPG')).statusCode).toBe(403);
    expect(
      (await dav(c, 'MOVE', '/dav/2024/IMG_0001.JPG', { headers: { destination: '/dav/x.jpg' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await dav(c, 'COPY', '/dav/2024/IMG_0001.JPG', { headers: { destination: '/dav/x.jpg' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await dav(c, 'PROPPATCH', '/dav/2024/IMG_0001.JPG', { payload: '<x/>' })).statusCode,
    ).toBe(403);

    const lock = await dav(c, 'LOCK', '/dav/2024/new.jpg', {
      payload: '<d:lockinfo xmlns:d="DAV:"/>',
    });
    expect(lock.statusCode).toBe(200);
    expect(lock.headers['lock-token']).toMatch(/^<opaquelocktoken:/);
    expect(
      (
        await dav(c, 'UNLOCK', '/dav/2024/new.jpg', {
          headers: { 'lock-token': lock.headers['lock-token'] },
        })
      ).statusCode,
    ).toBe(204);

    // The upload is in the device's folder of the library's uploads.
    const paths = await owner.db.execute<{ path: string }>(
      sql`select path from uploads where library_id = ${LIB} order by path`,
    );
    expect(paths.rows.map((r) => r.path)).toEqual(
      expect.arrayContaining(['Method-phone/2024/IMG_0001.JPG', 'Method-phone/clip.mov']),
    );
  });

  it('keeps each device in its own folder', async () => {
    const a = await newDevice(kim, 'Phone A');
    const b = await newDevice(sam, 'Phone B');
    expect((await dav(a, 'PUT', '/dav/only-a.jpg', { payload: await jpeg(3) })).statusCode).toBe(
      201,
    );
    const listB = await dav(b, 'PROPFIND', '/dav/', { headers: { depth: '1' } });
    expect(listB.body).not.toContain('only-a.jpg');
    expect(
      (await dav(b, 'PROPFIND', '/dav/../Phone-A/', { headers: { depth: '1' } })).statusCode,
    ).not.toBe(207);
    expect(
      (await dav(b, 'PROPFIND', '/dav/%2e%2e/Phone-A/', { headers: { depth: '1' } })).statusCode,
    ).not.toBe(207);
    expect(
      (await dav(b, 'PROPFIND', '/dav/a%2F..%2F..%2FPhone-A/', { headers: { depth: '1' } }))
        .statusCode,
    ).toBe(400);
    // Same name from another phone doesn't collide.
    expect((await dav(b, 'PUT', '/dav/only-a.jpg', { payload: await jpeg(4) })).statusCode).toBe(
      201,
    );
  });

  it('refuses uploads past the quota with 507 and stores nothing', async () => {
    const c = await newDevice(kim, 'Quota phone');
    await owner.db.execute(
      sql`update libraries set quota_bytes = used_bytes + 100 where id = ${LIB}`,
    );
    const photo = await jpeg(5);
    expect((await dav(c, 'PUT', '/dav/big.jpg', { payload: photo })).statusCode).toBe(507);
    // Without a length up front, it's refused once stored and counted.
    const chunked = await dav(c, 'PUT', '/dav/big2.jpg', { payload: Readable.from([photo]) });
    expect(chunked.statusCode).toBe(507);
    await owner.db.execute(sql`update libraries set quota_bytes = null where id = ${LIB}`);
    const n = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from uploads where library_id = ${LIB} and path like 'Quota-phone/%'`,
    );
    expect(n.rows[0]!.n).toBe(0);
  });

  it(
    'streams a 2 GB upload in flat memory, writing nothing to disk',
    { timeout: 600_000 },
    async () => {
      const c = await newDevice(kim, 'Stream phone');
      // A quota under the size: the whole upload streams, then it's refused, so the test
      // leaves nothing behind.
      await owner.db.execute(
        sql`update libraries set quota_bytes = used_bytes + 1000000000 where id = ${LIB}`,
      );
      const SIZE = 2 * 1024 ** 3;
      const chunk = Buffer.alloc(1024 * 1024, 7);
      let sent = 0;
      let peak = 0;
      // A temp folder of this test's own: the shared one changes with whatever else runs.
      const tmp = await mkdtemp(path.join(os.tmpdir(), 'dav-2gb-'));
      const tmpBefore = process.env.TMPDIR;
      process.env.TMPDIR = tmp;
      // Memory actually held, not garbage waiting for collection: collect before sampling.
      v8.setFlagsFromString('--expose-gc');
      const gc = vm.runInNewContext('gc') as () => void;
      gc();
      let base = 0;
      let peakBuffers = 0;
      // RSS at the halfway mark, and its peak growth over the second gigabyte.
      let half = 0;
      let secondHalfGrowth = 0;
      const body = new Readable({
        read() {
          if (sent >= SIZE) return this.push(null);
          const c = sent === 0 ? Buffer.concat([movHead(), chunk.subarray(64)]) : chunk;
          sent += c.length;
          if (sent % (128 * 1024 * 1024) < chunk.length) {
            gc();
            const m = process.memoryUsage();
            // RSS from the first sample on: by then the upload code and its connections are
            // loaded, so what's left is memory that grows with the upload, if any.
            if (!base) base = m.rss;
            peak = Math.max(peak, m.rss - base);
            if (sent >= SIZE / 2) {
              if (!half) half = m.rss;
              secondHalfGrowth = Math.max(secondHalfGrowth, m.rss - half);
            }
            peakBuffers = Math.max(peakBuffers, m.arrayBuffers);
          }
          this.push(c);
        },
      });
      const r = await dav(c, 'PUT', '/dav/huge.mov', { payload: body });
      await owner.db.execute(sql`update libraries set quota_bytes = null where id = ${LIB}`);
      expect(r.statusCode).toBe(507);
      expect(sent).toBe(SIZE);
      // Flat: buffers stay small, and memory doesn't grow with the upload. Buffering it would add
      // ~1 GB over the second half; right after the rest of the suite has loaded Postgres and
      // storage, RSS still drifts by up to ~40 MB, so the bounds sit well above that and far below.
      expect(peakBuffers).toBeLessThan(50 * 1024 * 1024);
      expect(secondHalfGrowth).toBeLessThan(96 * 1024 * 1024);
      expect(peak).toBeLessThan(128 * 1024 * 1024);
      process.env.TMPDIR = tmpBefore;
      expect(await readdir(tmp)).toEqual([]);
      await rm(tmp, { recursive: true });
    },
  );
});
