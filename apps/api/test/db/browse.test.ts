import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.ts';
import { createDb } from '../../src/db/client.ts';
import { items } from '../../src/db/schema.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { createSource } from '../../src/library/source.ts';
import { buildTestApp, FAST_SCRYPT, memoryOwnerStore, sessionCookie } from '../helpers.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(() => lib.setup());
afterEach(() => lib.teardown());

async function signedInApp(browse = createBrowseApi(db, lib.source(), () => lib.dataDir)) {
  const owner = memoryOwnerStore(await hashPassword('correct horse battery', FAST_SCRYPT));
  const { app } = await buildTestApp({ owner, browse });
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/password/login',
    payload: { password: 'correct horse battery' },
  });
  const cookie = sessionCookie(login);
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ url, headers: { cookie, ...headers } });
  return { app, get };
}

describe('timeline (D5.3)', () => {
  beforeEach(async () => {
    await lib.photo('a.jpg', 1, { taken: '2024:06:01 10:00:00' });
    await lib.photo('b.jpg', 2, { taken: '2024:06:01 12:00:00' });
    await lib.photo('c.jpg', 3, { taken: '2024:05:31 09:00:00' });
    // 23:30 local in New York is already June 2nd in UTC; it still belongs to June 1st.
    await lib.photo('ny.jpg', 4, { taken: '2024:06:01 23:30:00', offset: '-05:00' });
    await lib.photo('undated.jpg', 5);
    await lib.scan();
  });

  it('indexes counts per local day, with undated items separate', async () => {
    const { app, get } = await signedInApp();
    const res = await get('/api/timeline/index');
    expect(res.json()).toEqual({
      days: [
        { day: '2024-06-01', count: 3 },
        { day: '2024-05-31', count: 1 },
      ],
      undated: 1,
      total: 5,
    });
    await app.close();
  });

  it('lists a day range in timeline order: local day, then moment', async () => {
    const { app, get } = await signedInApp();
    const res = await get('/api/timeline/days?from=2024-06-01&to=2024-05-31');
    const ids = res.json().items.map((i: { id: string }) => i.id);
    expect(ids).toEqual([
      await lib.itemAt('ny.jpg'),
      await lib.itemAt('b.jpg'),
      await lib.itemAt('a.jpg'),
      await lib.itemAt('c.jpg'),
    ]);
    const undated = await get('/api/timeline/undated');
    expect(undated.json().items.map((i: { id: string }) => i.id)).toEqual([
      await lib.itemAt('undated.jpg'),
    ]);
    expect((await get('/api/timeline/days?from=2024-05-01&to=2024-06-01')).statusCode).toBe(400);
    await app.close();
  });

  it('hides trashed items from the timeline and its counts (D4.6)', async () => {
    await db
      .update(items)
      .set({ trashedAt: new Date() })
      .where(eq(items.id, await lib.itemAt('c.jpg')));
    const { app, get } = await signedInApp();
    expect((await get('/api/timeline/index')).json().days).toEqual([
      { day: '2024-06-01', count: 3 },
    ]);
    expect((await get('/api/timeline/days?from=2024-05-31&to=2024-05-31')).json().items).toEqual(
      [],
    );
    await app.close();
  });

  it('is owner-only', async () => {
    const { app } = await buildTestApp({
      browse: createBrowseApi(db, lib.source(), () => lib.dataDir),
    });
    expect((await app.inject('/api/timeline/index')).statusCode).toBe(401);
    expect((await app.inject('/api/media/h/' + 'a'.repeat(64) + '/thumb')).statusCode).toBe(401);
    await app.close();
  });
});

describe('item detail', () => {
  it('returns files, extracted and effective metadata, and file history', async () => {
    await lib.photo('x/a.jpg', 1, { taken: '2024:06:01 10:00:00', offset: '+02:00', gps: true });
    await lib.scan();
    const { app, get } = await signedInApp();
    const id = await lib.itemAt('x/a.jpg');
    const d = (await get(`/api/items/${id}`)).json();
    expect(d).toMatchObject({
      id,
      inbox: true,
      missing: false,
      effective: {
        localDate: '2024-06-01',
        sortAt: '2024-06-01T08:00:00.000Z',
        precision: 'exact',
      },
      extracted: { takenLocal: '2024-06-01 10:00:00', takenOffsetMinutes: 120, make: 'TestCam' },
      files: [{ path: 'x/a.jpg', role: 'primary', format: 'jpeg' }],
      events: [{ kind: 'added' }],
    });
    expect(d.effective.lat).toBeCloseTo(35.658, 2);
    expect((await get('/api/items/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    await app.close();
  });
});

describe('media', () => {
  it('serves thumbnails by content hash: placeholder until ready, then cached forever', async () => {
    await lib.photo('a.jpg', 1);
    await lib.scan();
    const { app, get } = await signedInApp();
    const { hash } = (await get(`/api/items/${await lib.itemAt('a.jpg')}`)).json();
    await (await import('../../src/library/derive.ts')).pendingDerivativeHashes(db);

    const before = await get(`/api/media/h/${hash}/thumb`);
    expect(before.statusCode).toBe(202);
    expect(before.headers['cache-control']).toBe('no-store');

    await lib.thumbnails();
    const ok = await get(`/api/media/h/${hash}/thumb`);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/webp');
    expect(ok.headers['cache-control']).toContain('immutable');
    const etag = ok.headers.etag as string;
    expect((await get(`/api/media/h/${hash}/thumb`, { 'if-none-match': etag })).statusCode).toBe(
      304,
    );
    expect((await get(`/api/media/h/${hash}/bogus`)).statusCode).toBe(404);
    await app.close();
  });

  it('streams originals from the photos folder, with ranges (D2.2)', async () => {
    const abs = await lib.photo('a.jpg', 1);
    await lib.scan();
    const bytes = await readFile(abs);
    const { app, get } = await signedInApp();
    const id = await lib.itemAt('a.jpg');

    const full = await get(`/api/media/items/${id}/original`);
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('image/jpeg');
    expect(full.rawPayload.equals(bytes)).toBe(true);

    const part = await get(`/api/media/items/${id}/original`, { range: 'bytes=0-9' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-9/${bytes.length}`);
    expect(part.rawPayload.equals(bytes.subarray(0, 10))).toBe(true);
    expect(
      (await get(`/api/media/items/${id}/original`, { range: 'bytes=999999-' })).statusCode,
    ).toBe(416);
    await app.close();
  });

  it('says clearly when the photos folder is unavailable or the file is gone', async () => {
    const abs = await lib.photo('a.jpg', 1);
    await lib.scan();
    const id = await lib.itemAt('a.jpg');

    const unmounted = await signedInApp(
      createBrowseApi(db, createSource(path.join(lib.root, 'gone')), () => lib.dataDir),
    );
    const res = await unmounted.get(`/api/media/items/${id}/original`);
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('source_unavailable');
    await unmounted.app.close();

    await rm(abs);
    const { app, get } = await signedInApp();
    expect((await get(`/api/media/items/${id}/original`)).json().error).toBe('file_missing');
    await app.close();
  });
});
