import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  analysisProgress,
  PRIORITY_BACKFILL,
  PRIORITY_NEW,
  queueNewPhoto,
  setAnalysisEnabled,
  startReanalysis,
  sweepAnalysis,
} from '../../src/analysis/analyze.ts';
import { analyzePhoto } from '../../src/analysis/job.ts';
import { createModelClient } from '../../src/analysis/model-client.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { type FakeModel, startFakeModel } from '../../src/dev/fake-model.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { createMissingService } from '../../src/library/missing.ts';
import { acceptSuggestedTag, setSuggestionHidden } from '../../src/library/suggestions.ts';
import { TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

/**
 * Photo analysis (ADR-0015, D15.4–D15.7) as the app role in a library's scope, with the
 * stand-in model service (plan A2).
 */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const metadata = createMetadataReader(2);
const fx = libraryFixture(lib, metadata);
const inA = <T>(fn: () => Promise<T>) => withLibrary(app.pool, TEST_LIBRARY_ID, null, fn);
let fake: FakeModel;

/** A pg-boss stand-in that records what was queued. */
let queued: { hash: string; priority: number }[] = [];
const boss = {
  insert: async (_q: string, jobs: { data: { hash: string }; priority?: number }[]) => {
    for (const j of jobs) queued.push({ hash: j.data.hash, priority: j.priority ?? 0 });
  },
} as never;

const deps = () => ({
  pool: app.pool,
  db: lib,
  blob: fx.blob,
  client: createModelClient({
    ANALYSIS_BASE_URL: fake.url,
    ANALYSIS_API_KEY: undefined,
    ANALYSIS_MODEL: 'fake-vision',
    ANALYSIS_HOSTING: 'self-hosted',
    ANALYSIS_TIMEOUT_MS: 5000,
  }),
});
const hashOf = async (rel: string) =>
  (
    await owner.db.execute<{ h: string }>(
      sql`select content_hash as h from files where path = ${rel} and library_id = ${TEST_LIBRARY_ID}`,
    )
  ).rows[0]!.h;
const analyzeAll = async (lastTry = false) => {
  const hashes = [...new Set(queued.map((q) => q.hash))];
  queued = [];
  const out: string[] = [];
  for (const h of hashes) out.push(await analyzePhoto(deps(), TEST_LIBRARY_ID, h, lastTry));
  return out;
};

beforeAll(async () => {
  fake = await startFakeModel();
});
beforeEach(async () => {
  queued = [];
  fake.setMode('normal');
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, tags, analysis_results, analysis_tags, analysis_usage cascade`,
  );
  await owner.db.execute(
    sql`delete from settings where key = 'analysisEnabled' and library_id = ${TEST_LIBRARY_ID}`,
  );
  await owner.db.execute(
    sql`update libraries set analysis_allowance = null where id = ${TEST_LIBRARY_ID}`,
  );
  await fx.attachFolder(owner.db, TEST_LIBRARY_ID);
  await fx.photo('green.jpg', 1, { taken: '2020:01:01 10:00:00' });
  await fx.photo('blue.jpg', 3, { taken: '2022:01:01 10:00:00' });
  await fx.photo('red.jpg', 6, { taken: '2024:01:01 10:00:00' });
  await copyFile(path.join(fx.root, 'green.jpg'), path.join(fx.root, 'green-copy.jpg'));
  await inA(async () => {
    await fx.scan();
    await fx.thumbnails();
  });
});
afterAll(async () => {
  await fake.close();
  await fx.teardown();
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

describe('analyzing photos (D15.2, D15.4)', () => {
  it('queues every photo content once, newest first, and stores what the model says', async () => {
    expect(await inA(() => sweepAnalysis(lib, boss))).toBe(3);
    const [red, blue, green] = (await Promise.all(
      ['red.jpg', 'blue.jpg', 'green.jpg'].map(hashOf),
    )) as [string, string, string];
    expect(queued).toEqual([
      { hash: red, priority: PRIORITY_BACKFILL },
      { hash: blue, priority: PRIORITY_BACKFILL },
      { hash: green, priority: PRIORITY_BACKFILL },
    ]);
    expect(await analyzeAll()).toEqual(['done', 'done', 'done']);

    const rows = await owner.db.execute<{
      content_hash: string;
      categories: string;
      ocr_text: string | null;
      place_guess: string | null;
      model: string;
    }>(sql`select content_hash, categories::text, ocr_text, place_guess, model
           from analysis_results where library_id = ${TEST_LIBRARY_ID}`);
    const byHash = new Map(rows.rows.map((r) => [r.content_hash, r]));
    expect(byHash.get(blue)).toMatchObject({
      categories: '{Travel}',
      ocr_text: 'TEXT BLUE',
      place_guess: 'Paris',
      model: 'fake-vision',
    });
    expect(byHash.get(red)?.categories).toBe('{Food}');
    const tags = await owner.db.execute<{ tag: string }>(
      sql`select tag from analysis_tags where content_hash = ${green} order by tag`,
    );
    expect(tags.rows.map((t) => t.tag)).toEqual(['fixture', 'green']);
    // Nothing curated was touched (D15.3).
    expect(
      (await owner.db.execute(sql`select 1 from item_tags where library_id = ${TEST_LIBRARY_ID}`))
        .rowCount,
    ).toBe(0);

    // Done: nothing more to queue, and a new photo of known content isn't queued again.
    expect(await inA(() => sweepAnalysis(lib, boss))).toBe(0);
    expect(await inA(() => queueNewPhoto(lib, boss, green))).toBe(false);
    const p = await inA(() => analysisProgress(lib));
    expect(p).toMatchObject({ enabled: true, total: 3, done: 3, waiting: 0, failed: 0 });
    expect(p.allowance).toEqual({ limit: null, used: 3 });
  });

  it('puts a new photo ahead of the backlog', async () => {
    const red = await hashOf('red.jpg');
    expect(await inA(() => queueNewPhoto(lib, boss, red))).toBe(true);
    expect(queued).toEqual([{ hash: red, priority: PRIORITY_NEW }]);
  });

  it('retries model trouble, then records the photo as failed and gives the analysis back', async () => {
    await inA(() => sweepAnalysis(lib, boss));
    const hashes = queued.map((q) => q.hash);
    fake.setMode('error');
    await expect(analyzePhoto(deps(), TEST_LIBRARY_ID, hashes[0]!, false)).rejects.toThrow();
    expect(await analyzePhoto(deps(), TEST_LIBRARY_ID, hashes[0]!, true)).toBe('failed');
    const p = await inA(() => analysisProgress(lib));
    expect(p).toMatchObject({ failed: 1, waiting: 2 });
    expect(p.allowance.used).toBe(0);
  });
});

describe('the monthly allowance (D15.5)', () => {
  it('stops at the allowance and continues the next month', async () => {
    await owner.db.execute(
      sql`update libraries set analysis_allowance = 2 where id = ${TEST_LIBRARY_ID}`,
    );
    const dec = new Date('2026-12-20T12:00:00Z');
    const jan = new Date('2027-01-02T12:00:00Z');
    expect(await inA(() => sweepAnalysis(lib, boss, dec))).toBe(2);
    const at = (now: Date) => ({ ...deps(), now: () => now });
    for (const q of queued.splice(0)) {
      expect(await analyzePhoto(at(dec), TEST_LIBRARY_ID, q.hash, false)).toBe('done');
    }
    // Used up: the sweep queues nothing, and a photo queued anyway waits.
    expect(await inA(() => sweepAnalysis(lib, boss, dec))).toBe(0);
    const waitingHash = await hashOf('green.jpg');
    const before = fake.imageRequests();
    expect(await analyzePhoto(at(dec), TEST_LIBRARY_ID, waitingHash, false)).toBe('waiting');
    expect(fake.imageRequests()).toBe(before);
    expect(await inA(() => analysisProgress(lib, dec))).toMatchObject({
      waiting: 1,
      waitingForAllowance: 1,
      allowance: { limit: 2, used: 2 },
    });
    // A new month.
    expect(await inA(() => sweepAnalysis(lib, boss, jan))).toBe(1);
    expect(await analyzePhoto(at(jan), TEST_LIBRARY_ID, queued[0]!.hash, false)).toBe('done');
  });

  it('with an allowance of 0, sends nothing', async () => {
    await owner.db.execute(
      sql`update libraries set analysis_allowance = 0 where id = ${TEST_LIBRARY_ID}`,
    );
    const before = fake.imageRequests();
    expect(await analyzePhoto(deps(), TEST_LIBRARY_ID, await hashOf('red.jpg'), false)).toBe(
      'waiting',
    );
    expect(fake.imageRequests()).toBe(before);
  });
});

describe('switching analysis off and re-analysis (D15.6, D15.7)', () => {
  it('off deletes results and suggestions, keeps accepted tags, and sends nothing more', async () => {
    await inA(() => sweepAnalysis(lib, boss));
    await analyzeAll();
    // An accepted suggestion is an ordinary curated tag.
    const red = await hashOf('red.jpg');
    await owner.db.execute(sql`
      with t as (insert into tags (library_id, name) values (${TEST_LIBRARY_ID}, 'red') returning id)
      insert into item_tags (library_id, item_id, tag_id)
      select ${TEST_LIBRARY_ID}, f.item_id, t.id from files f, t where f.content_hash = ${red}`);

    await inA(() => setAnalysisEnabled(lib, boss, false));
    const left = await owner.db.execute(
      sql`select 1 from analysis_results where library_id = ${TEST_LIBRARY_ID}
          union all select 1 from analysis_tags where library_id = ${TEST_LIBRARY_ID}`,
    );
    expect(left.rowCount).toBe(0);
    expect(
      (await owner.db.execute(sql`select 1 from item_tags where library_id = ${TEST_LIBRARY_ID}`))
        .rowCount,
    ).toBe(1);
    const before = fake.imageRequests();
    expect(await analyzePhoto(deps(), TEST_LIBRARY_ID, red, false)).toBe('skipped');
    expect(await inA(() => sweepAnalysis(lib, boss))).toBe(0);
    expect(await inA(() => queueNewPhoto(lib, boss, red))).toBe(false);
    expect(fake.imageRequests()).toBe(before);
    expect(await inA(() => analysisProgress(lib))).toMatchObject({ enabled: false, waiting: 0 });

    // On again: everything is queued.
    await inA(() => setAnalysisEnabled(lib, boss, true));
    expect(new Set(queued.map((q) => q.hash)).size).toBe(3);
  });

  it('re-analysis replaces suggestions, keeping hidden ones hidden', async () => {
    await inA(() => sweepAnalysis(lib, boss));
    await analyzeAll();
    const green = await hashOf('green.jpg');
    await owner.db.execute(
      sql`update analysis_tags set hidden_at = now() where content_hash = ${green} and tag = 'green'`,
    );
    expect(await inA(() => startReanalysis(lib, boss))).toBe(3);
    // Stale results stay searchable until replaced.
    expect(await inA(() => analysisProgress(lib))).toMatchObject({ done: 0, waiting: 3 });
    expect(await analyzeAll()).toEqual(['done', 'done', 'done']);
    const tags = await owner.db.execute<{ tag: string; hidden: boolean }>(
      sql`select tag, hidden_at is not null as hidden from analysis_tags
          where content_hash = ${green} order by tag`,
    );
    expect(tags.rows).toEqual([
      { tag: 'fixture', hidden: false },
      { tag: 'green', hidden: true },
    ]);
  });
});

describe('forgetting photos (D15.4)', () => {
  it('drops results only when no file has the content any more', async () => {
    await inA(() => sweepAnalysis(lib, boss));
    await analyzeAll();
    const green = await hashOf('green.jpg');
    // Both green files missing, then forgotten.
    await owner.db.execute(
      sql`update files set missing_since = now() where content_hash = ${green}`,
    );
    await owner.db.execute(sql`update items set missing = true
        where id in (select item_id from files where content_hash = ${green})`);
    const ids = (
      await owner.db.execute<{ id: string }>(
        sql`select distinct item_id as id from files where content_hash = ${green}`,
      )
    ).rows.map((r) => r.id);
    await withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, () =>
      createMissingService(lib).forget({ ids }, ids.length),
    );
    const r = await owner.db.execute<{ content_hash: string }>(
      sql`select content_hash from analysis_results where library_id = ${TEST_LIBRARY_ID}`,
    );
    expect(r.rows.map((x) => x.content_hash)).not.toContain(green);
    expect(r.rowCount).toBe(2);
  });
});

describe('suggestions in search and the app (D15.3, D16.4)', () => {
  const asEditor = <T>(fn: () => Promise<T>) =>
    withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, fn);
  const search = (q: string) =>
    inA(async () =>
      (await createBrowseApi(lib, fx.originals, fx.blob).list({ view: 'search', q }, 0, 100)).items
        .map((i) => i.id)
        .sort(),
    );
  const itemOf = (rel: string) => inA(() => fx.itemAt(rel));

  beforeEach(async () => {
    await inA(() => sweepAnalysis(lib, boss));
    await analyzeAll();
  });

  it('plain words match descriptions, text in images and suggested tags; category: filters', async () => {
    const blue = await itemOf('blue.jpg');
    const red = await itemOf('red.jpg');
    // The copy has the same content: one item, with a duplicate file (D2.5).
    const greens = [await itemOf('green.jpg')];
    expect(await itemOf('green-copy.jpg')).toBe(greens[0]);
    expect(await search('text blue')).toEqual([blue]);
    expect(await search('"mostly red"')).toEqual([red]);
    expect(await search('green')).toEqual(greens);
    expect(await search('category:food')).toEqual([red]);
    expect(await search('category:Nature')).toEqual(greens);
    expect(await search('-category:nature fixture')).toEqual([blue, red].sort());
    expect(await search('tag:green')).toEqual(greens);
    const cats = await inA(() => createCurationApi(lib, 'UTC').suggest('categories', 'tr', 5));
    expect(cats).toEqual([{ id: 'Travel', name: 'Travel', count: 1 }]);
    const tags = await inA(() => createCurationApi(lib, 'UTC').suggest('tags', 'gr', 5));
    expect(tags).toEqual([{ id: 'suggested:green', name: 'green', count: 1, suggested: true }]);
  });

  it('hidden suggestions are not searched', async () => {
    const hash = await hashOf('red.jpg');
    expect(await inA(() => setSuggestionHidden(lib, hash, 'red', true))).toBe(true);
    expect(await search('tag:red')).toEqual([]);
    // "red" is still in the description: plain words find it there.
    expect(await search('"mostly red"')).toHaveLength(1);
    expect(await search('fixture red')).toHaveLength(1);
    await inA(() => setSuggestionHidden(lib, hash, 'red', false));
    expect(await search('tag:red')).toHaveLength(1);
  });

  it('accepting is an undoable tag edit that leaves the suggestion', async () => {
    const greens = [await itemOf('green.jpg')];
    const blue = await itemOf('blue.jpg');
    const curation = createCurationApi(lib, 'UTC');
    const res = await asEditor(() =>
      acceptSuggestedTag(lib, curation.edits, { ids: [...greens, blue] }, 'Green'),
    );
    // Only the photo with the suggestion gets the tag.
    expect(res).toMatchObject({ affected: 1, withSuggestion: 1 });
    const detail = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(greens[0]!));
    expect(detail?.curated.tags.map((t) => t.name)).toEqual(['green']);
    expect(detail?.suggestions).toMatchObject({
      status: 'done',
      categories: ['Nature'],
      ocrText: 'TEXT GREEN',
      tags: [
        { tag: 'fixture', hidden: false },
        { tag: 'green', hidden: false },
      ],
    });
    // Undo removes the curated tag; the suggestion is still there.
    await asEditor(() => curation.edits.undo(res.operation!.id));
    const after = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(greens[0]!));
    expect(after?.curated.tags).toEqual([]);
    expect(after?.suggestions?.tags).toHaveLength(2);
    await expect(
      asEditor(() => acceptSuggestedTag(lib, curation.edits, { ids: [blue] }, 'green')),
    ).rejects.toMatchObject({ code: 'not_suggested' });
  });

  it('switching analysis off clears what search finds', async () => {
    await inA(() => setAnalysisEnabled(lib, boss, false));
    expect(await search('fixture')).toEqual([]);
    expect(await search('category:food')).toEqual([]);
  });
});
