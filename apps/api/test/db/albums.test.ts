import { rename } from 'node:fs/promises';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { albumItems, items } from '../../src/db/schema.ts';
import { createAlbumsService, createFoldersService } from '../../src/library/albums.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { EditError } from '../../src/library/edits.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);
const { edits } = createCurationApi(db, 'UTC');
const albums = createAlbumsService(db);
const folders = createFoldersService(db);

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await lib.setup();
  await db.execute(
    sql`truncate albums, album_items, edit_operations, edit_changes, settings cascade`,
  );
});
afterEach(() => lib.teardown());

const browse = () => createBrowseApi(db, lib.originals, lib.blob);
const order = async (albumId: string) =>
  (await browse().list({ view: 'album', albumId, showRejected: true }, 0, 1000)).items.map(
    (i) => i.id,
  );

async function photos(n: number) {
  for (let i = 0; i < n; i++)
    await lib.photo(`p/${String(i).padStart(3, '0')}.jpg`, i + 1, {
      taken: `2024:01:${String((i % 28) + 1).padStart(2, '0')} 10:00:00`,
    });
  await lib.scan();
  return Promise.all(
    Array.from({ length: n }, (_, i) => lib.itemAt(`p/${String(i).padStart(3, '0')}.jpg`)),
  );
}

describe('albums (D5.1)', () => {
  it('appends in selection order and keeps a stable custom order across many moves', async () => {
    const ids = await photos(12);
    const album = await albums.create({ title: 'Trip' });
    await edits.apply({ ids }, { addToAlbum: album.id });
    expect(await order(album.id)).toEqual(ids);

    // 150 pseudo-random moves, mirrored on a plain array.
    const expected = [...ids];
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
    for (let k = 0; k < 150; k++) {
      const item = expected[rand(expected.length)]!;
      const rest = expected.filter((x) => x !== item);
      const at = rand(rest.length + 1) - 1; // -1 = first
      const after = at < 0 ? null : rest[at]!;
      await edits.apply(
        { ids: [item] },
        { moveInAlbum: { albumId: album.id, itemId: item, afterItemId: after } },
      );
      rest.splice(at + 1, 0, item);
      expected.splice(0, expected.length, ...rest);
    }
    expect(await order(album.id)).toEqual(expected);
    // Positions stay short: moves only rewrite the moved row's key.
    const longest = await db.execute<{ n: number }>(
      sql`select max(length(position))::int as n from album_items`,
    );
    expect(longest.rows[0]!.n).toBeLessThan(40);
  });

  it('membership changes are curation, recorded and undoable — including position', async () => {
    const ids = await photos(4);
    const album = await albums.create({ title: 'Best' });
    const add = await edits.apply({ ids }, { addToAlbum: album.id });
    expect(add.operation!.summary).toBe('Added to album “Best”');
    expect(await db.$count(items, sql`inbox`)).toBe(0);

    const removed = await edits.apply({ ids: [ids[1]!] }, { removeFromAlbum: album.id });
    expect(await order(album.id)).toEqual([ids[0], ids[2], ids[3]]);
    await edits.undo(removed.operation!.id);
    expect(await order(album.id)).toEqual(ids); // back in its old place

    // A later move of the same photo blocks undoing the add for it.
    await edits.apply(
      { ids: [ids[0]!] },
      { moveInAlbum: { albumId: album.id, itemId: ids[0]!, afterItemId: ids[3]! } },
    );
    await expect(edits.undo(add.operation!.id)).rejects.toMatchObject({ code: 'undo_conflict' });

    const history = (await edits.itemHistory(ids[1]!))!;
    expect(history[0]!.changes).toContainEqual(
      expect.objectContaining({ field: 'albums', label: 'Best' }),
    );
  });

  it('flags trashed members instead of dropping them; counts and covers skip them', async () => {
    const ids = await photos(3);
    const album = await albums.create({ title: 'A' });
    await edits.apply({ ids }, { addToAlbum: album.id });
    await albums.update(album.id, { coverItemId: ids[0]! });
    await edits.apply({ ids: [ids[0]!] }, { trash: true });

    const list = await browse().list({ view: 'album', albumId: album.id }, 0, 100);
    expect(list.items.map((i) => [i.id, i.trashed])).toEqual([
      [ids[0], true],
      [ids[1], false],
      [ids[2], false],
    ]);
    const summary = (await albums.get(album.id))!;
    expect(summary.count).toBe(2);
    expect(summary.coverItemId).toBe(ids[1]); // the chosen cover is trashed; first visible member instead
    await expect(
      albums.update(album.id, { coverItemId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toThrow('not_member');
  });

  it('a scan moving files on the drive leaves albums unchanged', async () => {
    const ids = await photos(3);
    const album = await albums.create({ title: 'Moved' });
    await edits.apply({ ids }, { addToAlbum: album.id });
    const before = await db.select().from(albumItems).orderBy(albumItems.itemId);
    await rename(path.join(lib.root, 'p'), path.join(lib.root, 'q'));
    await lib.scan();
    expect(await db.select().from(albumItems).orderBy(albumItems.itemId)).toEqual(before);
    expect(await order(album.id)).toEqual(ids);
  });

  it('deleting an album keeps its photos, and old history can still be undone safely', async () => {
    const ids = await photos(2);
    const album = await albums.create({ title: 'Gone' });
    const add = await edits.apply({ ids }, { addToAlbum: album.id });
    expect(await albums.remove(album.id)).toBe(true);
    expect(await db.$count(items)).toBe(2);
    await edits.undo(add.operation!.id); // nothing to remove; must not fail
    await expect(edits.apply({ ids }, { addToAlbum: album.id })).rejects.toBeInstanceOf(EditError);
  });
});

describe('folders (D5.2)', () => {
  it('mirrors the tree read-only, with counts and ancestors', async () => {
    await lib.photo('2024/Japan/a.jpg', 1);
    await lib.photo('2024/Japan/b.jpg', 2);
    await lib.photo('2024/c.jpg', 3);
    await lib.photo('root.jpg', 4);
    await lib.scan();
    // The top level lists the sources: here the library's folder, named after it (D12.1).
    const top = (await folders.get())!;
    expect(top.folder).toMatchObject({ id: '', name: 'Folders', folderCount: 1 });
    expect(top.children.map((c) => [c.name, c.itemCount, c.folderCount])).toEqual([
      ['Photos', 1, 1],
    ]);
    const root = (await folders.get(top.children[0]!.id))!;
    expect(root.ancestors.map((a) => a.name)).toEqual(['Folders']);
    expect(root.children.map((c) => [c.name, c.itemCount, c.folderCount])).toEqual([
      ['2024', 1, 1],
    ]);
    const y = (await folders.get(root.children[0]!.id))!;
    const japan = (await folders.get(y.children[0]!.id))!;
    expect(japan.folder).toMatchObject({ name: 'Japan', itemCount: 2 });
    expect(japan.ancestors.map((a) => a.name)).toEqual(['Folders', 'Photos', '2024']);
    const list = await browse().list({ view: 'folder', folderId: japan.folder.id }, 0, 100);
    expect(list.items.map((i) => i.id)).toEqual([
      await lib.itemAt('2024/Japan/a.jpg'),
      await lib.itemAt('2024/Japan/b.jpg'),
    ]);
  });

  it('an item with files at two paths shows in both folders and once in the timeline (D2.4)', async () => {
    await lib.photo('one/a.jpg', 1, { taken: '2024:01:01 10:00:00' });
    await lib.photo('two/a-copy.jpg', 1, { taken: '2024:01:01 10:00:00' });
    await lib.scan();
    const top = (await folders.get())!;
    const [one, two] = (await folders.get(top.children[0]!.id))!.children;
    const id = await lib.itemAt('one/a.jpg');
    for (const f of [one!, two!]) {
      const list = await browse().list({ view: 'folder', folderId: f.id }, 0, 10);
      expect(list.items.map((i) => i.id)).toEqual([id]);
    }
    expect((await browse().timelineIndex({})).total).toBe(1);
    expect((await db.select().from(items).where(eq(items.id, id))).length).toBe(1);
  });
});
