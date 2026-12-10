import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { editOperations, items, itemTags, settings, tags } from '../../src/db/schema.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { EditError } from '../../src/library/edits.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);
const curation = createCurationApi(db, 'UTC');
const { edits } = curation;

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await lib.setup();
  await db.execute(
    sql`truncate edit_operations, edit_changes, tags, item_tags, people, item_people, settings cascade`,
  );
});
afterEach(() => lib.teardown());

const item = async (id: string) => (await db.select().from(items).where(eq(items.id, id)))[0]!;

async function expectEditError(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(EditError);
  expect((err as EditError).code).toBe(code);
  return err as EditError;
}

describe('edit service (D3.4, D4.1)', () => {
  it('a bulk edit of 10,000 items is one operation, fast, and undoable', async () => {
    const ids = (
      await db.execute<{ id: string }>(
        sql`insert into items (inbox) select true from generate_series(1, 10000) returning id`,
      )
    ).rows.map((r) => r.id);

    const t0 = performance.now();
    const res = await edits.apply(
      { ids },
      { set: { caption: 'Summer trip' }, addTags: ['Beach', 'Family'] },
    );
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(2000);
    expect(res.affected).toBe(10_000);
    expect(res.operation!.itemCount).toBe(10_000);
    expect(await db.$count(editOperations)).toBe(1);
    expect(await db.$count(itemTags)).toBe(20_000);
    expect(await db.$count(items, sql`inbox`)).toBe(0);

    const t1 = performance.now();
    await edits.undo(res.operation!.id);
    expect(performance.now() - t1).toBeLessThan(2000);
    expect(await db.$count(itemTags)).toBe(0);
    expect(await db.$count(items, sql`caption is null and inbox`)).toBe(10_000);
  });

  it('records only real changes and leaves the Inbox; undo restores it', async () => {
    await lib.photo('a.jpg', 1);
    await lib.photo('b.jpg', 2);
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    const b = await lib.itemAt('b.jpg');
    await edits.apply({ ids: [a] }, { set: { favorite: true } });

    const res = await edits.apply({ ids: [a, b] }, { set: { favorite: true } });
    expect(res.affected).toBe(1); // a was already a favorite
    expect((await item(a)).inbox).toBe(false);
    expect((await item(b)).inbox).toBe(false);

    await edits.undo(res.operation!.id);
    expect(await item(b)).toMatchObject({ favorite: false, inbox: true });
    expect(await item(a)).toMatchObject({ favorite: true, inbox: false });

    // No-op edits don't create operations.
    expect((await edits.apply({ ids: [a] }, { set: { favorite: true } })).operation).toBeNull();
  });

  it('marking reviewed leaves the Inbox without other changes (D4.1)', async () => {
    await lib.photo('a.jpg', 1);
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    const res = await edits.apply({ ids: [a] }, { markReviewed: true });
    expect(await item(a)).toMatchObject({ inbox: false });
    expect((await item(a)).reviewedAt).not.toBeNull();
    await edits.undo(res.operation!.id);
    expect(await item(a)).toMatchObject({ inbox: true, reviewedAt: null });
  });

  it('refuses to undo when a later operation changed the same values', async () => {
    await lib.photo('a.jpg', 1);
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    const first = await edits.apply({ ids: [a] }, { set: { caption: 'one' } });
    const second = await edits.apply({ ids: [a] }, { set: { caption: 'two' } });
    const err = await expectEditError(edits.undo(first.operation!.id), 'undo_conflict');
    expect(err.details).toEqual([
      expect.objectContaining({ itemId: a, field: 'caption', operationId: second.operation!.id }),
    ]);

    await edits.undo(second.operation!.id);
    expect((await item(a)).caption).toBe('one');
    await edits.undo(first.operation!.id);
    expect((await item(a)).caption).toBeNull();
    await expectEditError(edits.undo(first.operation!.id), 'already_undone');
  });

  it("doesn't put an item back in the Inbox if it was curated again later", async () => {
    await lib.photo('a.jpg', 1);
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    const fav = await edits.apply({ ids: [a] }, { set: { favorite: true } });
    await edits.apply({ ids: [a] }, { set: { title: 'Sunset' } });
    await edits.undo(fav.operation!.id);
    expect(await item(a)).toMatchObject({ favorite: false, title: 'Sunset', inbox: false });
  });

  it('tags are unique ignoring case and keep the first spelling; autocomplete by usage', async () => {
    await lib.photo('a.jpg', 1);
    await lib.photo('b.jpg', 2);
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    const b = await lib.itemAt('b.jpg');
    await edits.apply({ ids: [a] }, { addTags: ['Beach', 'beach ', 'Boat'] });
    await edits.apply({ ids: [a, b] }, { addTags: ['BEACH'] });
    expect((await db.select().from(tags)).map((t) => t.name).sort()).toEqual(['Beach', 'Boat']);
    expect(await curation.suggest('tags', 'b', 10)).toEqual([
      expect.objectContaining({ name: 'Beach', count: 2 }),
      expect.objectContaining({ name: 'Boat', count: 1 }),
    ]);
    expect(await curation.suggest('tags', '%', 10)).toEqual([]);

    await edits.apply({ ids: [a] }, { removeTags: ['bEaCh'] });
    expect(await db.$count(itemTags, eq(itemTags.itemId, a))).toBe(1);

    await edits.apply({ ids: [a] }, { addPeople: ['Ana'] });
    const history = (await edits.itemHistory(a))!;
    expect(history[0]!.changes).toContainEqual(
      expect.objectContaining({ field: 'people', label: 'Ana', new: true }),
    );
    expect(history.at(-1)!.operation.summary).toBe('Added tag “Beach”, “Boat”');
  });

  it('dates: approximate, shift keeps spacing, time zone moves the moment, revert', async () => {
    await lib.photo('a.jpg', 1, { taken: '2024:06:01 10:00:00' });
    await lib.photo('b.jpg', 2, { taken: '2024:06:01 10:15:00' });
    await lib.photo('undated.jpg', 3);
    await lib.scan();
    const [a, b, u] = [
      await lib.itemAt('a.jpg'),
      await lib.itemAt('b.jpg'),
      await lib.itemAt('undated.jpg'),
    ];

    const shifted = await edits.apply({ ids: [a, b, u] }, { shiftMinutes: 120 });
    expect(shifted).toMatchObject({ affected: 2, skipped: 1 });
    const [ia, ib] = [await item(a), await item(b)];
    expect(ia.effSortAt).toEqual(new Date('2024-06-01T12:00:00Z'));
    expect(ib.effSortAt!.getTime() - ia.effSortAt!.getTime()).toBe(15 * 60_000);

    await edits.apply({ ids: [a] }, { set: { timeZone: 'Asia/Tokyo' } });
    expect(await item(a)).toMatchObject({
      effLocalDate: '2024-06-01',
      effSortAt: new Date('2024-06-01T03:00:00Z'),
    });

    await edits.apply(
      { ids: [u] },
      { set: { date: { precision: 'season', year: 1985, season: 'summer' } } },
    );
    expect(await item(u)).toMatchObject({
      effLocalDate: '1985-06-01',
      effDatePrecision: 'season',
      effDateLabel: 'Summer 1985',
      inbox: false,
    });

    await edits.apply({ ids: [a] }, { revert: ['date', 'timeZone'] });
    expect(await item(a)).toMatchObject({
      curDatePrecision: null,
      curTimeZone: null,
      effSortAt: new Date('2024-06-01T10:00:00Z'),
    });
    await expectEditError(
      edits.apply({ ids: [a] }, { set: { timeZone: 'Mars/Base' } }),
      'invalid_time_zone',
    );
  });

  it('a scan after curation leaves every curated field untouched (D3.1)', async () => {
    await lib.photo('a.jpg', 1, { taken: '2024:06:01 10:00:00', gps: true });
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    await edits.apply(
      { ids: [a] },
      {
        set: {
          title: 'T',
          caption: 'C',
          favorite: true,
          date: { precision: 'year', year: 1999 },
          timeZone: 'Europe/Paris',
          location: { lat: 10, lon: 20, place: 'Somewhere' },
        },
        addTags: ['x'],
        addPeople: ['y'],
      },
    );
    const before = await item(a);

    // The file changes in place (new content, new date): extracted values refresh, curation stays.
    await lib.photo('a.jpg', 9, { taken: '2010:01:01 00:00:00' });
    await lib.scan();
    const after = await item(a);
    for (const k of [
      'title',
      'caption',
      'favorite',
      'curDatePrecision',
      'curLocalTime',
      'curTimeZone',
      'curLat',
      'curLon',
      'curPlace',
    ] as const) {
      expect(after[k], k).toEqual(before[k]);
    }
    expect(after).toMatchObject({
      effLocalDate: '1999-01-01',
      effDateLabel: '1999',
      effLat: 10,
      effPlace: 'Somewhere',
    });
    expect(await db.$count(itemTags, eq(itemTags.itemId, a))).toBe(1);
  });

  it('changing the default time zone moves photos without an offset (R3)', async () => {
    await lib.photo('a.jpg', 1, { taken: '2024:06:01 10:00:00' });
    await lib.photo('b.jpg', 2, { taken: '2024:06:01 10:00:00', offset: '+02:00' });
    await lib.scan();
    const [a, b] = [await lib.itemAt('a.jpg'), await lib.itemAt('b.jpg')];
    expect(await curation.getSettings()).toEqual({ defaultTimeZone: 'UTC', hemisphere: 'north' });
    await curation.updateSettings({ defaultTimeZone: 'America/New_York' });
    expect((await item(a)).effSortAt).toEqual(new Date('2024-06-01T14:00:00Z'));
    expect((await item(b)).effSortAt).toEqual(new Date('2024-06-01T08:00:00Z'));
    expect(await db.$count(settings)).toBe(1);
    await expect(curation.updateSettings({ defaultTimeZone: 'Nope/Nope' })).rejects.toThrow(
      'invalid_time_zone',
    );
  });

  it('recent operations report undo state', async () => {
    await lib.photo('a.jpg', 1);
    await lib.scan();
    const a = await lib.itemAt('a.jpg');
    const op = await edits.apply({ ids: [a] }, { set: { caption: 'x' } });
    await edits.undo(op.operation!.id);
    const recent = await edits.recent();
    expect(recent.map((o) => [o.kind, o.undone, o.undoable])).toEqual([
      ['undo', false, true],
      ['edit', true, false],
    ]);
    expect(await db.$count(items, inArray(items.id, [a]))).toBe(1);
  });
});
