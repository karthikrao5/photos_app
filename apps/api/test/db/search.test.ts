import { rename } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { createAlbumsService } from '../../src/library/albums.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);
const curation = createCurationApi(db, 'UTC');
const { edits } = curation;
const albums = createAlbumsService(db);

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await lib.setup();
  await db.execute(
    sql`truncate albums, album_items, tags, item_tags, people, item_people, edit_operations, edit_changes, settings cascade`,
  );
});
afterEach(() => lib.teardown());

const search = async (q: string, showRejected = false) =>
  (
    await createBrowseApi(db, lib.source(), () => lib.dataDir).list(
      { view: 'search', q, showRejected },
      0,
      1000,
    )
  ).items.map((i) => i.id);
const ids: Record<string, string> = {};

/** A small library: a(2024-06 Japan, GPS, iPhone), b(2023-12), c(undated), d(2024-01 Japan). */
async function seed() {
  await lib.photo('2024/Japan/a.jpg', 1, {
    taken: '2024:06:15 10:00:00',
    gps: true,
    model: 'iPhone 15 Pro',
  });
  await lib.photo('2023/b.jpg', 2, { taken: '2023:12:31 23:00:00', model: 'Pixel 8' });
  await lib.photo('misc/c.jpg', 3);
  await lib.photo('2024/Japan/Kyoto/d.jpg', 4, { taken: '2024:01:02 09:00:00' });
  await lib.scan();
  for (const k of ['a', 'b', 'c', 'd']) {
    const p = {
      a: '2024/Japan/a.jpg',
      b: '2023/b.jpg',
      c: 'misc/c.jpg',
      d: '2024/Japan/Kyoto/d.jpg',
    }[k]!;
    ids[k] = await lib.itemAt(p);
  }
}
const set = (...ks: string[]) => ks.map((k) => ids[k]).sort();
const sorted = async (q: string, showRejected = false) => (await search(q, showRejected)).sort();

describe('search (D5.4)', () => {
  it('plain text matches titles, captions, tags, people, albums and folder paths', async () => {
    await seed();
    await edits.apply({ ids: [ids.a!] }, { set: { title: 'Golden Pavilion' } });
    await edits.apply(
      { ids: [ids.b!] },
      { set: { caption: 'New year fireworks' }, addTags: ['Party'] },
    );
    await edits.apply({ ids: [ids.c!] }, { addPeople: ['Anna Lee'] });
    const album = await albums.create({ title: 'Best of Spring' });
    await edits.apply({ ids: [ids.d!] }, { addToAlbum: album.id });

    expect(await sorted('pavilion')).toEqual(set('a'));
    expect(await sorted('FIREWORK')).toEqual(set('b')); // partial, case-insensitive
    expect(await sorted('party')).toEqual(set('b'));
    expect(await sorted('anna')).toEqual(set('c'));
    expect(await sorted('spring')).toEqual(set('d'));
    expect(await sorted('kyoto')).toEqual(set('d')); // folder name
    expect(await sorted('japan')).toEqual(set('a', 'd'));
    expect(await sorted('japan -pavilion')).toEqual(set('d'));
    expect(await sorted('"new year"')).toEqual(set('b'));
    expect(await sorted('')).toEqual(set('a', 'b', 'c', 'd'));
  });

  it('search text follows renames, removals, undo and moves on disk', async () => {
    await seed();
    const album = await albums.create({ title: 'Holiday' });
    const add = await edits.apply({ ids: [ids.a!, ids.b!] }, { addToAlbum: album.id });
    expect(await sorted('holiday')).toEqual(set('a', 'b'));
    await albums.update(album.id, { title: 'Vacation' });
    expect(await sorted('holiday')).toEqual([]);
    expect(await sorted('vacation')).toEqual(set('a', 'b'));
    await edits.undo(add.operation!.id);
    expect(await sorted('vacation')).toEqual([]);
    await edits.apply({ ids: [ids.c!] }, { addToAlbum: album.id });
    await albums.remove(album.id);
    expect(await sorted('vacation')).toEqual([]);

    await rename(path.join(lib.root, 'misc'), path.join(lib.root, 'Scans'));
    await lib.scan();
    expect(await sorted('scans')).toEqual(set('c'));
    expect(await sorted('misc')).toEqual([]);
  });

  it('value filters: tag, person, album, folder, camera, place, and exclusion', async () => {
    await seed();
    await edits.apply({ ids: [ids.a!, ids.b!] }, { addTags: ['beach'] });
    await edits.apply({ ids: [ids.b!] }, { addPeople: ['Anna'] });
    const album = await albums.create({ title: 'Japan 2024' });
    await edits.apply({ ids: [ids.a!, ids.d!] }, { addToAlbum: album.id });
    await edits.apply(
      { ids: [ids.d!] },
      { set: { location: { lat: 35, lon: 135.7, place: 'Kyoto, Japan' } } },
    );

    expect(await sorted('tag:Beach')).toEqual(set('a', 'b'));
    expect(await sorted('-tag:beach')).toEqual(set('c', 'd'));
    expect(await sorted('tag:bea')).toEqual([]); // exact names, not prefixes
    expect(await sorted('person:anna')).toEqual(set('b'));
    expect(await sorted('album:"japan 2024"')).toEqual(set('a', 'd'));
    expect(await sorted('folder:2024/Japan')).toEqual(set('a', 'd')); // includes subfolders
    expect(await sorted('folder:kyoto')).toEqual(set('d')); // by name
    expect(await sorted('folder:2024/jap')).toEqual([]);
    expect(await sorted('camera:iphone')).toEqual(set('a'));
    expect(await sorted('camera:"pixel 8"')).toEqual(set('b'));
    expect(await sorted('place:kyoto')).toEqual(set('d'));
    expect(await sorted('has:location')).toEqual(set('a', 'd'));
    expect(await sorted('-has:location')).toEqual(set('b', 'c'));
    expect(await sorted('tag:beach person:anna')).toEqual(set('b'));
  });

  it('flags: fav, inbox, undated, missing; rejected shows rejected items even with the switch off', async () => {
    await seed();
    await edits.apply({ ids: [ids.a!] }, { set: { favorite: true } });
    await edits.apply({ ids: [ids.b!] }, { set: { rejected: true } });
    await edits.apply({ ids: [ids.d!] }, { trash: true });

    expect(await sorted('fav')).toEqual(set('a'));
    expect(await sorted('-fav')).toEqual(set('c')); // b rejected, d trashed: hidden
    expect(await sorted('-fav', true)).toEqual(set('b', 'c'));
    expect(await sorted('rejected')).toEqual(set('b'));
    expect(await sorted('inbox')).toEqual(set('c')); // a and b were curated
    expect(await sorted('undated')).toEqual(set('c'));
    expect(await sorted('japan')).toEqual(set('a')); // trashed d never shows in search

    await rename(path.join(lib.root, 'misc/c.jpg'), path.join(lib.root, 'c.gone'));
    await lib.scan();
    expect(await sorted('missing')).toEqual(set('c'));
  });

  it('dates: exact days, months and ranges; approximate dates match by overlap (D3.3)', async () => {
    await seed();
    expect(await sorted('date:2024')).toEqual(set('a', 'd'));
    expect(await sorted('date:2024-06')).toEqual(set('a'));
    expect(await sorted('date:2023-12-31')).toEqual(set('b'));
    expect(await sorted('date:2023-12..2024-01')).toEqual(set('b', 'd'));
    expect(await sorted('date:..2023')).toEqual(set('b'));
    expect(await sorted('-date:2024')).toEqual(set('b', 'c'));

    // c: "Summer 2024" (Jun–Aug). Overlaps 2024-08 and 2024-07..2025 but not 2024-05.
    await edits.apply(
      { ids: [ids.c!] },
      { set: { date: { precision: 'season', season: 'summer', year: 2024 } } },
    );
    expect(await sorted('date:2024-08')).toEqual(set('c'));
    expect(await sorted('date:2024-07..2025')).toEqual(set('c'));
    expect(await sorted('date:2024-05')).toEqual([]);
    // b: "the 1990s" overlaps 1995.
    await edits.apply({ ids: [ids.b!] }, { set: { date: { precision: 'decade', year: 1990 } } });
    expect(await sorted('date:1995')).toEqual(set('b'));
    expect(await sorted('undated')).toEqual([]);
  });

  it('results are in timeline order and can be bulk-edited as a query selection', async () => {
    await seed();
    expect(await search('date:2023..2024')).toEqual([ids.a, ids.d, ids.b]);
    const res = await edits.apply(
      { query: { view: 'search', q: 'japan' }, exclude: [ids.d!] },
      { addTags: ['trip'] },
    );
    expect(res.affected).toBe(1);
    expect(await sorted('tag:trip')).toEqual(set('a'));
  });

  it('suggests tags, people and albums', async () => {
    await seed();
    await edits.apply({ ids: [ids.a!] }, { addTags: ['beach', 'bear'] });
    await albums.create({ title: 'Japan 2024' });
    expect((await curation.suggest('tags', 'be', 10)).map((s) => s.name).sort()).toEqual([
      'beach',
      'bear',
    ]);
    expect((await curation.suggest('albums', 'pan', 10)).map((s) => s.name)).toEqual([
      'Japan 2024',
    ]);
  });
});
