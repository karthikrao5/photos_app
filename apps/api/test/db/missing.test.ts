import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import {
  albumItems,
  editChanges,
  editOperations,
  files,
  items,
  itemTags,
} from '../../src/db/schema.ts';
import { createAlbumsService } from '../../src/library/albums.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { EditError } from '../../src/library/edits.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import {
  createDuplicatesService,
  createMissingService,
  ForgetError,
} from '../../src/library/missing.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);
const { edits } = createCurationApi(db, 'UTC');
const albums = createAlbumsService(db);
const missing = createMissingService(db);
const duplicates = createDuplicatesService(db);

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await lib.setup();
  await db.execute(
    sql`truncate albums, album_items, tags, item_tags, people, item_people, edit_operations, edit_changes, backup_runs, settings cascade`,
  );
});
afterEach(() => lib.teardown());

async function threePhotos() {
  await lib.photo('a.jpg', 1, { taken: '2024:01:01 10:00:00' });
  await lib.photo('b.jpg', 2, { taken: '2024:01:02 10:00:00' });
  await lib.photo('c.jpg', 3, { taken: '2024:01:03 10:00:00' });
  await lib.scan();
  return {
    a: await lib.itemAt('a.jpg'),
    b: await lib.itemAt('b.jpg'),
    c: await lib.itemAt('c.jpg'),
  };
}

describe('missing items and forgetting (D2.4, D7.3)', () => {
  it('lists missing items with paths and a curated summary; warns without a recent backup', async () => {
    const { a, b } = await threePhotos();
    await edits.apply({ ids: [a] }, { addTags: ['beach'], set: { title: 'Sunset' } });
    const album = await albums.create({ title: 'Trip' });
    await edits.apply({ ids: [a] }, { addToAlbum: album.id });
    await rm(path.join(lib.root, 'a.jpg'));
    await rm(path.join(lib.root, 'b.jpg'));
    await lib.scan();

    const r = await missing.list(0, 100);
    expect(r.total).toBe(2);
    expect(r.curatedTotal).toBe(1);
    expect(r.backupWarning).toBe(true);
    const ma = r.items.find((i) => i.id === a)!;
    expect(ma.paths).toEqual([{ path: 'a.jpg', missingSince: expect.any(String) }]);
    expect(ma.hash).toBeTruthy(); // the thumbnail survives
    expect(ma.curated).toMatchObject({
      any: true,
      title: 'Sunset',
      tags: ['beach'],
      albums: ['Trip'],
    });
    expect(r.items.find((i) => i.id === b)!.curated.any).toBe(false);

    await db.execute(
      sql`insert into backup_runs (status, trigger, finished_at) values ('succeeded', 'manual', now() - interval '2 hours')`,
    );
    expect((await missing.list(0, 1)).backupWarning).toBe(false);
  });

  it('forgets exactly the chosen missing items and everything attached, and logs it', async () => {
    const { a, b, c } = await threePhotos();
    await edits.apply({ ids: [a, b, c] }, { addTags: ['keep'] });
    const album = await albums.create({ title: 'Trip' });
    await edits.apply({ ids: [a, c] }, { addToAlbum: album.id });
    await albums.update(album.id, { coverItemId: a });
    await rm(path.join(lib.root, 'a.jpg'));
    await rm(path.join(lib.root, 'b.jpg'));
    await lib.scan();

    const res = await missing.forget({ ids: [a] }, 1);
    expect(res).toMatchObject({ forgotten: 1, curated: 1 });
    expect((await db.select({ id: items.id }).from(items)).map((r) => r.id).sort()).toEqual(
      [b, c].sort(),
    );
    expect(await db.$count(files, sql`item_id = ${a}`)).toBe(0);
    expect(await db.$count(itemTags)).toBe(2);
    expect(await db.$count(albumItems)).toBe(1);
    expect(await db.$count(editChanges, sql`item_id = ${a}`)).toBe(0);
    expect(await db.$count(editChanges, sql`item_id = ${c}`)).toBeGreaterThan(0);
    expect((await albums.get(album.id))!.coverItemId).toBe(c);

    const [op] = await db
      .select()
      .from(editOperations)
      .where(sql`kind = 'forget'`);
    expect(op).toMatchObject({
      itemCount: 1,
      summary: 'Forgot 1 missing item (1 with curated data)',
    });
    expect(await db.$count(editChanges, sql`operation_id = ${op!.id}`)).toBe(0);
    await expect(edits.undo(op!.id)).rejects.toMatchObject({ code: 'not_undoable' });
    expect((await edits.recent(5)).find((o) => o.id === op!.id)!.undoable).toBe(false);
    expect(EditError).toBeDefined();
  });

  it('refuses items that are not missing, and counts that do not match', async () => {
    const { a, b } = await threePhotos();
    await rm(path.join(lib.root, 'a.jpg'));
    await lib.scan();
    await expect(missing.forget({ ids: [a, b] }, 2)).rejects.toMatchObject({
      code: 'not_missing',
      details: { ids: [b] },
    });
    await expect(missing.forget({ all: true }, 5)).rejects.toMatchObject({
      code: 'count_mismatch',
    });
    expect(await db.$count(items)).toBe(3);
    await expect(missing.forget({ all: true }, 1)).resolves.toMatchObject({ forgotten: 1 });
    await expect(missing.forget({ all: true }, 1)).rejects.toBeInstanceOf(ForgetError);
  });

  it('a missing item that reappears before being forgotten is relinked with its curated data', async () => {
    const { a } = await threePhotos();
    await edits.apply({ ids: [a] }, { addTags: ['beach'], set: { caption: 'Hi', favorite: true } });
    const away = `${lib.root}-a.bak`;
    await rename(path.join(lib.root, 'a.jpg'), away);
    await lib.scan();
    expect((await missing.list(0, 10)).items.map((i) => i.id)).toEqual([a]);

    await mkdir(path.join(lib.root, 'moved'));
    await rename(away, path.join(lib.root, 'moved', 'a.jpg'));
    await lib.scan();
    expect((await missing.list(0, 10)).total).toBe(0);
    expect(await lib.itemAt('moved/a.jpg')).toBe(a);
    const [it] = await db
      .select()
      .from(items)
      .where(sql`id = ${a}`);
    expect(it).toMatchObject({ caption: 'Hi', favorite: true, missing: false });
    expect(await db.$count(itemTags, sql`item_id = ${a}`)).toBe(1);
  });
});

describe('duplicates report (D2.5)', () => {
  it('groups present paths by content across items and roles, sorted by wasted space', async () => {
    await lib.photo('x/one.jpg', 1);
    await lib.photo('y/one-copy.jpg', 1);
    await lib.photo('z/one-again.jpg', 1);
    await lib.photo('z/one-more.jpg', 1);
    await lib.photo('two.jpg', 2);
    await lib.photo('two-copy.jpg', 2);
    await lib.photo('single.jpg', 3);
    await lib.scan();
    // Make a second item share content with "two" (changed in place to the same bytes).
    await lib.photo('other.jpg', 4);
    await lib.scan();
    await copyFile(path.join(lib.root, 'two.jpg'), path.join(lib.root, 'other.jpg'));
    await lib.scan();

    const r = await duplicates.list('count', 0, 10);
    expect(r.groups).toBe(2);
    const [first, second] = r.items;
    expect(first!.files.map((f) => f.path)).toEqual([
      'x/one.jpg',
      'y/one-copy.jpg',
      'z/one-again.jpg',
      'z/one-more.jpg',
    ]);
    expect(first!.count).toBe(4);
    expect(first!.wasted).toBe(first!.size * 3);
    expect(first!.files.map((f) => f.folder)).toEqual(['x', 'y', 'z', 'z']);
    expect(new Set(first!.files.map((f) => f.role))).toEqual(new Set(['primary', 'duplicate']));
    expect(second!.files.map((f) => f.path)).toEqual(['other.jpg', 'two-copy.jpg', 'two.jpg']);
    expect(new Set(second!.files.map((f) => f.itemId)).size).toBe(2); // two items share content
    expect(r.files).toBe(7);
    expect(r.wasted).toBe(first!.wasted + second!.wasted);
    const byWaste = (await duplicates.list('wasted', 0, 10)).items.map((g) => g.wasted);
    expect(byWaste).toEqual([...byWaste].sort((x, y) => y - x));

    // Missing copies don't count.
    await rm(path.join(lib.root, 'y/one-copy.jpg'));
    await rm(path.join(lib.root, 'z/one-again.jpg'));
    await rm(path.join(lib.root, 'z/one-more.jpg'));
    await lib.scan();
    expect((await duplicates.list('path', 0, 10)).items.map((g) => g.count)).toEqual([3]);
  });
});
