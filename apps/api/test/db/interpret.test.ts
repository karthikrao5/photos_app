import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { interpretSentence } from '../../src/analysis/interpret.ts';
import { createModelClient } from '../../src/analysis/model-client.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { type FakeModel, startFakeModel } from '../../src/dev/fake-model.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

/** Sentences in the search box (ADR-0016, D16.4; plan A11), with the stand-in model. */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const metadata = createMetadataReader(2);
const fx = libraryFixture(lib, metadata);
const inA = <T>(fn: () => Promise<T>) =>
  withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, fn);
let fake: FakeModel;

const client = () =>
  createModelClient({
    ANALYSIS_BASE_URL: fake.url,
    ANALYSIS_API_KEY: undefined,
    ANALYSIS_MODEL: 'fake-vision',
    ANALYSIS_HOSTING: 'self-hosted',
    ANALYSIS_TIMEOUT_MS: 5000,
  });
const interpret = (text: string, withModel = true) =>
  inA(() =>
    interpretSentence(
      { db: lib, client: withModel ? client() : null, timeZone: async () => 'Europe/Paris' },
      text,
    ),
  );

beforeAll(async () => {
  fake = await startFakeModel();
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, people, tags, albums, query_interpretations cascade`,
  );
  await fx.attachFolder(owner.db, TEST_LIBRARY_ID);
  await fx.photo('a.jpg', 1, { taken: '2024:05:01 10:00:00' });
  await inA(() => fx.scan());
  // A photo in Paris and a person called David: the library's names.
  await owner.db.execute(
    sql`update items set eff_city = 'Paris', eff_country = 'France' where library_id = ${TEST_LIBRARY_ID}`,
  );
  await owner.db.execute(
    sql`insert into people (library_id, name) values (${TEST_LIBRARY_ID}, 'David')`,
  );
});
beforeEach(() => fake.setMode('normal'));
afterAll(async () => {
  await fake.close();
  await fx.teardown();
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

describe('interpreting sentences (D16.4)', () => {
  it('“Photos in Paris from 2024 with David” becomes three chips', async () => {
    expect(await interpret('Photos in Paris from 2024 with David')).toEqual({
      query: 'person:David place:Paris date:2024',
      by: 'model',
    });
  });

  it('names the library doesn’t have become description text', async () => {
    expect(await interpret('Photos in Lisbon with Bob at sunset')).toEqual({
      query: 'shows:"sunset Bob Lisbon"',
      by: 'model',
    });
  });

  it('caches per sentence; a new person makes a fresh interpretation', async () => {
    const before = fake.sentenceRequests();
    await interpret('Photos with Carla in Paris');
    await interpret(
      'photos  with carla in paris'.replace('carla', 'Carla').replace('paris', 'Paris'),
    );
    expect(fake.sentenceRequests()).toBe(before + 1);
    await owner.db.execute(
      sql`insert into people (library_id, name) values (${TEST_LIBRARY_ID}, 'Carla')`,
    );
    expect((await interpret('Photos with Carla in Paris')).query).toBe('person:Carla place:Paris');
    expect(fake.sentenceRequests()).toBe(before + 2);
  });

  it('without a model service, or when it fails, local rules interpret', async () => {
    expect(await interpret('Photos in Paris from 2024 with David', false)).toEqual({
      query: 'place:Paris date:2024 person:David',
      by: 'words',
    });
    fake.setMode('error');
    expect(await interpret('David on the beach in summer')).toEqual({
      query: 'person:David shows:"beach summer"',
      by: 'words',
    });
    const [n] = (
      await owner.db.execute<{ n: number }>(
        sql`select count(*)::int as n from query_interpretations where library_id = ${TEST_LIBRARY_ID}`,
      )
    ).rows;
    // Four sentences from the model; fallbacks aren't cached.
    expect(n!.n).toBe(4);
  });
});
