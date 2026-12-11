import { existsSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { dropOrphanedAnalysis, setAnalysisEnabled } from '../../src/analysis/analyze.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { createImageEmbedder, createTextEmbedder } from '../../src/similarity/clip.ts';
import { embedPhoto, pendingEmbeddings, sweepEmbeddings } from '../../src/similarity/embed.ts';
import { TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

/**
 * Image similarity (ADR-0016, D16.4 description chips, D16.5 More like this) with the real
 * CLIP model files (`pnpm --filter @photos/api models:fetch`).
 */
const MODELS = path.resolve(import.meta.dirname, '../../models');
if (!existsSync(path.join(MODELS, 'clip/onnx/vision_model_quantized.onnx'))) {
  throw new Error('CLIP model files missing: run `pnpm --filter @photos/api models:fetch`.');
}
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const metadata = createMetadataReader(2);
const fx = libraryFixture(lib, metadata);
const images = createImageEmbedder(MODELS);
const texts = createTextEmbedder(MODELS);
const inA = <T>(fn: () => Promise<T>) =>
  withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, fn);
const boss = { insert: async () => {} } as never;

const ids: Record<string, string> = {};
const names = () => Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
async function search(q: string, embed = true) {
  const browse = createBrowseApi(lib, fx.originals, fx.blob, undefined, embed ? texts : undefined);
  const r = await inA(() => browse.list({ view: 'search', q }, 0, 100));
  const n = names();
  return { order: r.items.map((i) => n[i.id]), total: r.total };
}
async function embedAll() {
  const hashes = await inA(() => pendingEmbeddings(lib));
  for (const h of hashes) await inA(() => embedPhoto(lib, fx.blob, images, TEST_LIBRARY_ID, h));
  return hashes.length;
}

beforeAll(async () => {
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, image_embeddings, analysis_results, analysis_tags cascade`,
  );
  await fx.attachFolder(owner.db, TEST_LIBRARY_ID);
  // Seeds 1, 3 and 6 make greenish, purple and red squares (library-fixture.ts).
  await fx.photo('green.jpg', 1, { taken: '2020:01:01 10:00:00' });
  await fx.photo('purple.jpg', 3, { taken: '2022:01:01 10:00:00' });
  await fx.photo('red.jpg', 6, { taken: '2024:01:01 10:00:00' });
  await inA(async () => {
    await fx.scan();
    await fx.thumbnails();
  });
  for (const n of ['green', 'purple', 'red']) ids[n] = await inA(() => fx.itemAt(`${n}.jpg`));
});
afterAll(async () => {
  await fx.teardown();
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

describe('image embeddings (D16.4)', () => {
  it('embeds every photo content once, whether or not analysis is on', async () => {
    await inA(() => setAnalysisEnabled(lib, boss, false));
    expect(await inA(() => sweepEmbeddings(lib, boss))).toBe(3);
    expect(await embedAll()).toBe(3);
    expect(await inA(() => pendingEmbeddings(lib))).toEqual([]);
    const [r] = (
      await owner.db.execute<{ n: number; dims: number }>(
        sql`select count(*)::int as n, max(vector_dims(embedding)) as dims from image_embeddings where library_id = ${TEST_LIBRARY_ID}`,
      )
    ).rows;
    expect(r).toEqual({ n: 3, dims: 512 });
  });
});

describe('description chips and More like this (D16.4, D16.5)', () => {
  beforeEach(async () => {
    await embedAll();
  });

  it('ranks by what photos show; without a ranking chip, newest first', async () => {
    expect((await search('')).order).toEqual(['red', 'purple', 'green']);
    expect((await search('shows:"a red square"')).order[0]).toBe('red');
    expect((await search('shows:"a green square"')).order[0]).toBe('green');
    // Ranking chips don't narrow.
    expect((await search('shows:"a red square"')).total).toBe(3);
  });

  it('filters still narrow ranked results', async () => {
    const r = await search('shows:"a red square" date:..2022');
    expect(r.total).toBe(2);
    expect(r.order).not.toContain('red');
  });

  it('More like this excludes the photo itself and combines with filters', async () => {
    const r = await search(`similar:${ids.red}`);
    expect(r.total).toBe(2);
    expect(r.order).not.toContain('red');
    expect((await search(`similar:${ids.red} date:2020`)).order).toEqual(['green']);
  });

  it('without the text model, a description ranks by what analysis says', async () => {
    await owner.db.execute(
      sql`update items set analysis_text = 'a bright red square' where id = ${ids.green}`,
    );
    expect((await search('shows:"red square"', false)).order[0]).toBe('green');
    await owner.db.execute(sql`update items set analysis_text = '' where id = ${ids.green}`);
  });

  it('forgotten photos lose their embeddings', async () => {
    await owner.db.execute(sql`delete from files where path = 'red.jpg'`);
    await inA(() => dropOrphanedAnalysis(lib));
    const [r] = (
      await owner.db.execute<{ n: number }>(
        sql`select count(*)::int as n from image_embeddings where library_id = ${TEST_LIBRARY_ID}`,
      )
    ).rows;
    expect(r!.n).toBe(2);
  });
});
