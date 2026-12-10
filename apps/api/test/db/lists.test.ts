import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.ts';
import { createDb } from '../../src/db/client.ts';
import { files, items } from '../../src/db/schema.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { visibleItems } from '../../src/library/visibility.ts';
import { buildTestApp, FAST_SCRYPT, memoryOwnerStore, sessionCookie } from '../helpers.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);
const curation = createCurationApi(db, 'UTC');

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await lib.setup();
  await db.execute(sql`truncate edit_operations, edit_changes, tags, item_tags, settings cascade`);
});
afterEach(() => lib.teardown());

async function app(photosDirHost?: string) {
  const owner = memoryOwnerStore(await hashPassword('correct horse battery', FAST_SCRYPT));
  const { app } = await buildTestApp({
    owner,
    browse: createBrowseApi(db, lib.source(), () => lib.dataDir),
    curation,
    photosDirHost,
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/password/login',
    payload: { password: 'correct horse battery' },
  });
  const cookie = sessionCookie(login);
  const get = async (url: string) => (await app.inject({ url, headers: { cookie } })).json();
  const post = (url: string, payload?: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { cookie, origin: 'http://localhost', host: 'localhost' },
      payload,
    });
  return { app, get, post };
}

/** A library with a normal, a rejected, a trashed, a missing and an undated item. */
async function mixedLibrary() {
  await lib.photo('normal.jpg', 1, { taken: '2024:06:01 10:00:00' });
  await lib.photo('rejected.jpg', 2, { taken: '2024:06:02 10:00:00' });
  await lib.photo('trashed.jpg', 3, { taken: '2024:06:03 10:00:00' });
  await lib.photo('missing.jpg', 4, { taken: '2024:06:04 10:00:00' });
  await lib.photo('undated.jpg', 5);
  await lib.scan();
  const id = Object.fromEntries(
    await Promise.all(
      ['normal', 'rejected', 'trashed', 'missing', 'undated'].map(async (n) => [
        n,
        await lib.itemAt(`${n}.jpg`),
      ]),
    ),
  ) as Record<'normal' | 'rejected' | 'trashed' | 'missing' | 'undated', string>;
  await curation.edits.apply({ ids: [id.rejected] }, { set: { rejected: true } });
  await curation.edits.apply({ ids: [id.trashed] }, { trash: true });
  await db.update(items).set({ missing: true }).where(eq(items.id, id.missing));
  return id;
}

const visibleIds = async (opts: Parameters<typeof visibleItems>[0]) =>
  (await db.select({ id: items.id }).from(items).where(visibleItems(opts))).map((r) => r.id).sort();

describe('visibility everywhere (D4.5, D4.6, D2.4)', () => {
  it('every list and count route agrees with visibleItems()', async () => {
    const id = await mixedLibrary();
    const { app: a, get } = await app();
    for (const showRejected of [false, true]) {
      const q = showRejected ? '?showRejected=true' : '';
      const expected = await visibleIds({ showRejected });
      expect(expected.includes(id.missing)).toBe(true);
      expect(expected.includes(id.trashed)).toBe(false);
      expect(expected.includes(id.rejected)).toBe(showRejected);

      const index = await get(`/api/timeline/index${q}`);
      expect(index.total).toBe(expected.length);
      const days = await get(
        `/api/timeline/days?from=2030-01-01&to=1900-01-01${q ? `&showRejected=true` : ''}`,
      );
      const undated = await get(`/api/timeline/undated${q}`);
      const timelineIds = [...days.items, ...undated.items].map((i: { id: string }) => i.id).sort();
      expect(timelineIds).toEqual(expected);

      // The Inbox: visible items not yet curated. Rejecting and trashing aren't curation for
      // trash, but rejecting is, so the rejected item left the Inbox either way.
      const inbox = await get(`/api/lists/inbox${q}`);
      const inboxExpected = (
        await db
          .select({ id: items.id })
          .from(items)
          .where(sql`${visibleItems({ showRejected })} and inbox`)
      )
        .map((r) => r.id)
        .sort();
      expect(inbox.items.map((i: { id: string }) => i.id).sort()).toEqual(inboxExpected);
      expect(inbox.total).toBe(inboxExpected.length);
    }

    const trash = await get('/api/lists/trash');
    expect(trash.items.map((i: { id: string }) => i.id)).toEqual(
      await visibleIds({ view: 'trash' }),
    );
    expect(await get('/api/counts')).toEqual({ inbox: 3, trash: 1, rejected: 1, missing: 1 });
    await a.close();
  });

  it('trashing is not curation (the item stays in the Inbox) but restore brings it back to lists', async () => {
    const id = await mixedLibrary();
    expect((await db.select().from(items).where(eq(items.id, id.trashed)))[0]!.inbox).toBe(true);
    await curation.edits.apply({ ids: [id.trashed] }, { trash: false });
    expect(await visibleIds({})).toContain(id.trashed);
  });
});

describe('query selections (D4.3)', () => {
  it('applies to everything in a list except exclusions, resolved on the server', async () => {
    const id = await mixedLibrary();
    const res = await curation.edits.apply(
      { query: { view: 'inbox' }, exclude: [id.normal] },
      { addTags: ['Trip'] },
    );
    // Inbox = normal, missing, undated (rejected left it; trashed is hidden). Minus normal.
    expect(res.affected).toBe(2);
    const tagged = await db.execute<{ item_id: string }>(sql`select item_id from item_tags`);
    expect(tagged.rows.map((r) => r.item_id).sort()).toEqual([id.missing, id.undated].sort());
    await curation.edits.undo(res.operation!.id);
    expect((await db.execute(sql`select 1 from item_tags`)).rows).toHaveLength(0);
  });

  it('works through the bulk route', async () => {
    await mixedLibrary();
    const { app: a, post } = await app();
    const res = await post('/api/edits', {
      selection: { query: { view: 'timeline' } },
      set: { favorite: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().affected).toBe(3); // normal, missing, undated (rejected hidden, trashed hidden)
    await a.close();
  });
});

describe('Empty trash (D4.6)', () => {
  it('exports every present file of trashed items and marks them, deleting nothing', async () => {
    const id = await mixedLibrary();
    await lib.photo('copies/trashed-copy.jpg', 3, { taken: '2024:06:03 10:00:00' }); // duplicate
    await lib.scan();
    const { app: a, post, get } = await app('/volume1/photos');
    const res = await post('/api/trash/empty');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="trash-paths-\d{4}-\d{2}-\d{2}\.txt"/,
    );
    expect(res.body).toBe('/volume1/photos/copies/trashed-copy.jpg\n/volume1/photos/trashed.jpg\n');
    const trash = await get('/api/lists/trash');
    expect(trash.items[0]).toMatchObject({ id: id.trashed, trashEmptied: true });
    expect(await db.$count(files)).toBe(6); // nothing deleted

    // Restoring clears the emptied mark (and undo of the restore puts it back).
    const restored = await curation.edits.apply({ ids: [id.trashed] }, { trash: false });
    expect(
      (await db.select().from(items).where(eq(items.id, id.trashed)))[0]!.trashEmptiedAt,
    ).toBeNull();
    await curation.edits.undo(restored.operation!.id);
    expect(
      (await db.select().from(items).where(eq(items.id, id.trashed)))[0]!.trashEmptiedAt,
    ).not.toBeNull();
    await a.close();
  });

  it('without a host path, lists paths relative to the photos folder', async () => {
    await mixedLibrary();
    const { app: a, post } = await app();
    expect((await post('/api/trash/empty')).body).toBe('trashed.jpg\n');
    await a.close();
  });
});
