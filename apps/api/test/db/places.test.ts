import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { storeAnalysis } from '../../src/analysis/analyze.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { loadPlaces } from '../../src/library/places.ts';
import { TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

/** Place names from bundled data (ADR-0016, D16.3) and `place:` (D16.4). */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const metadata = createMetadataReader(2);
const fx = libraryFixture(lib, metadata);
const FIXTURES = path.join(import.meta.dirname, '../fixtures/places');
const inA = <T>(fn: () => Promise<T>) =>
  withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, fn);
const curation = createCurationApi(lib, 'UTC');

/** Sets an item's curated location and returns its effective place. */
async function placeAt(
  id: string,
  lat: number | null,
  lon: number | null,
  place: string | null = null,
) {
  await inA(() => curation.edits.apply({ ids: [id] }, { set: { location: { lat, lon, place } } }));
  const d = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(id));
  return [d!.effective.city, d!.effective.region, d!.effective.country];
}
const search = (q: string) =>
  inA(async () =>
    (await createBrowseApi(lib, fx.originals, fx.blob).list({ view: 'search', q }, 0, 100)).items
      .map((i) => i.id)
      .sort(),
  );

let a: string;
let b: string;
beforeAll(async () => {
  await owner.db.execute(sql`delete from app_meta where key = 'places'`);
  const r = await loadPlaces(owner.db, FIXTURES, { minPlaces: 1 });
  expect(r).toMatchObject({ loaded: true, count: 6 });
});
beforeEach(async () => {
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, edit_operations, edit_changes, analysis_results, analysis_tags cascade`,
  );
  await fx.attachFolder(owner.db, TEST_LIBRARY_ID);
  await fx.photo('a.jpg', 1, { taken: '2020:01:01 10:00:00' });
  await fx.photo('b.jpg', 2, { taken: '2021:01:01 10:00:00', gps: true });
  await inA(() => fx.scan());
  a = await inA(() => fx.itemAt('a.jpg'));
  b = await inA(() => fx.itemAt('b.jpg'));
});
afterAll(async () => {
  await fx.teardown();
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

describe('naming locations (D16.3)', () => {
  it('names a photo from its camera location', async () => {
    const d = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(b));
    expect([d!.effective.city, d!.effective.region, d!.effective.country]).toEqual([
      'Tokyo',
      'Tokyo',
      'Japan',
    ]);
  });

  it('city centre, outskirts, region only, sea and the poles', async () => {
    expect(await placeAt(a, 48.8566, 2.3522)).toEqual(['Paris', 'Île-de-France', 'France']);
    // 30 km out: still Paris.
    expect(await placeAt(a, 48.85, 2.76)).toEqual(['Paris', 'Île-de-France', 'France']);
    // 100 km north: the region and country, no city.
    expect(await placeAt(a, 49.75, 2.35)).toEqual([null, 'Île-de-France', 'France']);
    // Mid-Atlantic and near the North Pole: nothing.
    expect(await placeAt(a, 40, -40)).toEqual([null, null, null]);
    expect(await placeAt(a, 89.9, 0)).toEqual([null, null, null]);
  });

  it('a big city reaches further than a small town next to it', async () => {
    // The Eiffel Tower: Vanves's centre is about as near as Paris's, but Paris reaches further.
    expect(await placeAt(a, 48.8584, 2.2945)).toEqual(['Paris', 'Île-de-France', 'France']);
    expect(await placeAt(a, 48.8216, 2.2899)).toEqual(['Vanves', 'Île-de-France', 'France']);
  });

  it('finds the nearest place across the antimeridian', async () => {
    // Waiyevo is at 179.98°E; this point is at 179.99°W, about 3 km away.
    expect(await placeAt(a, -16.8, -179.99)).toEqual(['Waiyevo', 'Northern', 'Fiji']);
  });

  it('the curated location overrides the camera location', async () => {
    expect(await placeAt(b, 47.37, 8.54)).toEqual(['Zürich', 'Zurich', 'Switzerland']);
    // Reverting brings back the camera location's place.
    await inA(() => curation.edits.apply({ ids: [b] }, { revert: ['location'] }));
    const d = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(b));
    expect(d!.effective.city).toBe('Tokyo');
  });
});

describe('place: (D16.4)', () => {
  it('matches city, region or country, ignoring accents and case, and typed place names', async () => {
    await placeAt(a, 47.37, 8.54);
    expect(await search('place:zurich')).toEqual([a]);
    expect(await search('place:ZÜRICH')).toEqual([a]);
    expect(await search('place:switzerland')).toEqual([a]);
    expect(await search('place:japan')).toEqual([b]);
    expect(await search('-place:japan')).toEqual([a]);
    // A place typed by hand, without coordinates.
    await placeAt(a, null, null, 'Grandma’s garden');
    expect(await search('place:"grandma"')).toEqual([a]);
    const sug = await inA(() => curation.suggest('places', 'to', 5));
    expect(sug).toEqual([{ id: 'Tokyo', name: 'Tokyo', count: 2 }]);
  });

  it('a photo without a location matches by the analysis place guess', async () => {
    const hash = (
      await owner.db.execute<{ h: string }>(
        sql`select content_hash as h from files where path = 'a.jpg' and library_id = ${TEST_LIBRARY_ID}`,
      )
    ).rows[0]!.h;
    await inA(() =>
      storeAnalysis(lib, hash, 'm', {
        tags: [],
        categories: ['Travel'],
        description: null,
        ocrText: null,
        placeGuess: { name: 'Zürich', kind: 'city' },
      }),
    );
    expect(await search('place:zurich')).toEqual([a]);
    // With a location, the guess doesn't count: the location decides.
    await placeAt(a, 48.8566, 2.3522);
    expect(await search('place:zurich')).toEqual([]);
    expect(await search('place:paris')).toEqual([a]);
  });
});

describe('the place data', () => {
  it('is read-only for the app and loads once per version', async () => {
    // 42501: insufficient privilege.
    await expect(app.db.execute(sql`delete from places`)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    expect(await loadPlaces(owner.db, FIXTURES, { minPlaces: 1 })).toMatchObject({
      loaded: false,
      count: 6,
    });
    await expect(loadPlaces(owner.db, FIXTURES)).resolves.toMatchObject({ loaded: false });
    await expect(loadPlaces(owner.db, FIXTURES, { force: true })).rejects.toThrow(
      /expected 100000\+/,
    );
  });
});
