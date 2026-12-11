import { existsSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createFaceEngine, type DetectedFace, type FaceEngine } from '../../src/faces/engine.ts';
import {
  createFaceActions,
  FaceError,
  faceProgress,
  facesEnabled,
  peopleView,
  pendingFaceScans,
  proposeMerges,
  scanFaces,
  setFacesEnabled,
  sweepFaces,
} from '../../src/faces/faces.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { keys } from '../../src/storage/blob-store.ts';
import { OTHER_LIBRARY_ID, TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

/**
 * Face recognition (ADR-0016, D16.1, D16.2; plan A13, A14). Grouping, naming and search use a
 * stand-in engine with two synthetic people; one test runs YuNet and SFace on public-domain
 * portraits (`pnpm --filter @photos/api models:fetch`).
 */
const MODELS = path.resolve(import.meta.dirname, '../../models');
const PORTRAITS = path.join(MODELS, 'face-portraits');
if (!existsSync(path.join(MODELS, 'faces')) || !existsSync(PORTRAITS)) {
  throw new Error(
    'Face models or portraits missing: run `pnpm --filter @photos/api models:fetch`.',
  );
}
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const metadata = createMetadataReader(2);
const fx = libraryFixture(lib, metadata);
const curation = createCurationApi(lib, 'UTC');
const actions = createFaceActions(lib);
const inA = <T>(fn: () => Promise<T>) =>
  withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, fn);
const inB = <T>(fn: () => Promise<T>) =>
  withLibrary(app.pool, OTHER_LIBRARY_ID, TEST_ACCOUNT_ID, fn);
const queued: string[] = [];
const boss = {
  insert: async (_q: string, jobs: { data: { hash: string } }[]) => {
    queued.push(...jobs.map((j) => j.data.hash));
  },
} as never;

/** Two synthetic people: embeddings near two orthogonal directions. */
function face(person: 'A' | 'B' | 'A2', n: number, x = 0.1): DetectedFace {
  const e = new Float32Array(128);
  const base = person === 'B' ? 1 : 0;
  e[base] = 1;
  // A2 looks like A, but not enough to join A's group: a "Same person?" proposal.
  if (person === 'A2') e[2] = 2.57;
  e[10 + n] = 0.25;
  const len = Math.hypot(...e);
  return { box: { x, y: 0.1, w: 0.3, h: 0.4 }, score: 0.95, embedding: e.map((v) => v / len) };
}

/** Who is in each fixture photo, by its preview's average colour. */
const cast = new Map<string, DetectedFace[]>();
const colourKey = async (jpeg: Buffer) => {
  const { channels } = await sharp(jpeg).stats();
  return channels.map((c) => Math.round(c.mean / 8)).join(',');
};
const stand: FaceEngine = {
  model: 'stand-in',
  async detect(jpeg) {
    return cast.get(await colourKey(jpeg)) ?? [];
  },
};

const ids: Record<string, string> = {};
const hashes: Record<string, string> = {};
async function search(q: string) {
  const r = await inA(() =>
    createBrowseApi(lib, fx.originals, fx.blob).list({ view: 'search', q }, 0, 100),
  );
  const byId = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
  return r.items.map((i) => byId[i.id]).sort();
}
async function scanAll(engine = stand) {
  for (const h of await inA(() => pendingFaceScans(lib))) {
    await inA(() => scanFaces(lib, fx.blob, engine, TEST_LIBRARY_ID, h));
  }
}
const groupOf = async (photo: string) => {
  const r = await inA(() =>
    lib.execute<{ group_id: string }>(
      sql`select group_id from faces where content_hash = ${hashes[photo]!} and group_id is not null order by x`,
    ),
  );
  return r.rows.map((x) => x.group_id);
};

beforeAll(async () => {
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, people, face_scans, face_groups, faces, face_merge_proposals, settings, edit_operations cascade`,
  );
  await fx.attachFolder(owner.db, TEST_LIBRARY_ID);
  const photos: [string, number, DetectedFace[]][] = [
    ['a1', 1, [face('A', 1)]],
    ['a2', 2, [face('A', 2)]],
    ['b1', 3, [face('B', 1)]],
    ['ab', 4, [face('A', 3, 0.1), face('B', 2, 0.6)]],
    ['a2x', 5, [face('A2', 4)]],
    ['none', 6, []],
  ];
  for (const [name, seed, i] of photos) {
    await fx.photo(`${name}.jpg`, seed, { taken: `2024:01:0${seed} 10:00:00` });
  }
  await inA(async () => {
    await fx.scan();
    await fx.thumbnails();
  });
  const rows = await inA(() =>
    lib.execute<{ id: string; path: string; content_hash: string }>(
      sql`select i.id, f.path, f.content_hash from items i join files f on f.id = i.primary_file_id`,
    ),
  );
  for (const r of rows.rows) {
    const name = path.basename(r.path, '.jpg');
    ids[name] = r.id;
    hashes[name] = r.content_hash;
    const preview = await fx.blob.getBuffer(
      keys.derived(TEST_LIBRARY_ID, r.content_hash, 'preview'),
    );
    cast.set(await colourKey(preview), photos.find((p) => p[0] === name)![2]);
  }
  expect(cast.size).toBe(photos.length);
}, 120_000);
afterAll(async () => {
  await fx.teardown();
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

describe('face recognition (D16.1, D16.2)', () => {
  it('is off for a new library: nothing is queued or scanned', async () => {
    expect(await inA(() => facesEnabled(lib))).toBe(false);
    expect(await inA(() => sweepFaces(lib, boss))).toBe(0);
    expect(await inA(() => scanFaces(lib, fx.blob, stand, TEST_LIBRARY_ID, hashes.a1!))).toBe(
      'skipped',
    );
  });

  it('switching on queues every photo; similar faces are grouped', async () => {
    await inA(() => setFacesEnabled(lib, boss, true));
    expect(queued.sort()).toEqual(Object.values(hashes).sort());
    await scanAll();
    const p = await inA(() => faceProgress(lib));
    expect(p).toMatchObject({ enabled: true, total: 6, done: 6, faces: 6, groups: 3 });
    const [a] = await groupOf('a1');
    expect(await groupOf('a2')).toEqual([a]);
    const [b] = await groupOf('b1');
    expect(await groupOf('ab')).toEqual([a, b]);
    // A2 starts a group of its own.
    expect((await groupOf('a2x'))[0]).not.toBe(a);
  });

  it('naming a group makes person: and plain words find its photos', async () => {
    const [a] = await groupOf('a1');
    await inA(() => actions.updateGroup(a!, { name: 'Alice' }));
    expect(await search('person:alice')).toEqual(['a1', 'a2', 'ab']);
    expect(await search('alice')).toEqual(['a1', 'a2', 'ab']);
    const view = await inA(() => peopleView(lib, { editor: true }));
    expect(view.people).toMatchObject([{ name: 'Alice', count: 3 }]);
    expect(view.people[0]!.cover).not.toBeNull();
    // Unnamed groups, largest first: B (2 faces), then A2 (1).
    expect(view.groups.map((g) => g.faceCount)).toEqual([2, 1]);
    // Viewers see named people only.
    expect(await inA(() => peopleView(lib, { editor: false }))).toMatchObject({
      groups: [],
      proposals: [],
    });
  });

  it('a removed face no longer stands for the person', async () => {
    const f = await inA(() =>
      lib.execute<{ id: string }>(sql`select id from faces where content_hash = ${hashes.a2!}`),
    );
    await inA(() => actions.removeFace(f.rows[0]!.id));
    expect(await search('person:alice')).toEqual(['a1', 'ab']);
    // Moving it back into the group restores it, and pins it there.
    const [a] = await groupOf('a1');
    await inA(() => actions.moveFace(f.rows[0]!.id, a!));
    expect(await search('person:alice')).toEqual(['a1', 'a2', 'ab']);
  });

  it('"Same person?" proposals, merging and dismissing', async () => {
    expect(await inA(() => proposeMerges(lib))).toBe(1);
    const view = await inA(() => peopleView(lib, { editor: true }));
    expect(view.proposals).toHaveLength(1);
    const [a] = await groupOf('a1');
    const [a2] = await groupOf('a2x');
    expect([view.proposals[0]!.a.id, view.proposals[0]!.b.id].sort()).toEqual([a, a2].sort());
    await inA(() => actions.mergeGroups(a2!, a!));
    expect(await search('person:alice')).toEqual(['a1', 'a2', 'a2x', 'ab']);
    expect((await inA(() => peopleView(lib, { editor: true }))).proposals).toEqual([]);
    await expect(inA(() => actions.mergeGroups(a!, a!))).rejects.toBeInstanceOf(FaceError);
  });

  it('confirming a recognized person adds them to the curated People, in history', async () => {
    const before = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(ids.ab!));
    expect(before!.faces.map((f) => f.person?.name ?? null)).toEqual(['Alice', null]);
    await inA(() => curation.edits.apply({ ids: [ids.ab!] }, { addPeople: ['Alice'] }));
    const after = await inA(() => createBrowseApi(lib, fx.originals, fx.blob).item(ids.ab!));
    expect(after!.curated.people.map((p) => p.name)).toEqual(['Alice']);
    const h = await inA(() => curation.edits.itemHistory(ids.ab!));
    expect(JSON.stringify(h)).toContain('Alice');
  });

  it("another library sees none of this library's faces", async () => {
    const [a] = await groupOf('a1');
    const n = await inB(() =>
      lib.execute<{ n: number }>(
        sql`select (select count(*) from faces) + (select count(*) from face_groups) + (select count(*) from face_scans) as n`,
      ),
    );
    expect(Number(n.rows[0]!.n)).toBe(0);
    await expect(inB(() => actions.updateGroup(a!, { name: 'Mallory' }))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('switching off deletes faces, groups and proposals; curated People stay', async () => {
    await inA(() => setFacesEnabled(lib, boss, false));
    expect(await inA(() => faceProgress(lib))).toMatchObject({
      enabled: false,
      faces: 0,
      groups: 0,
      done: 0,
    });
    const left = await owner.db.execute<{ n: number }>(
      sql`select (select count(*) from faces) + (select count(*) from face_groups) + (select count(*) from face_merge_proposals) as n`,
    );
    expect(Number(left.rows[0]!.n)).toBe(0);
    // Only the confirmed photo still has Alice, as a curated person.
    expect(await search('person:alice')).toEqual(['ab']);
    expect(await search('alice')).toEqual(['ab']);
  });
});

describe('the real face models', () => {
  it('finds and groups two people in public-domain portraits', async () => {
    const real = await createFaceEngine(MODELS);
    for (const p of ['biden-2013', 'biden-2021', 'harris-ag', 'harris-vp', 'obama-family']) {
      await copyFile(path.join(PORTRAITS, `${p}.jpg`), path.join(fx.root, `${p}.jpg`));
    }
    await inA(async () => {
      await fx.scan();
      await fx.thumbnails();
      await setFacesEnabled(lib, boss, true);
    });
    const t = Date.now();
    await scanAll(real);
    const perPhoto = (Date.now() - t) / 11;
    console.log(`face detection: ${Math.round(perPhoto)} ms per photo on one core`);
    const r = await inA(() =>
      lib.execute<{ path: string; groups: string[] }>(sql`
        select f.path, array_agg(fa.group_id::text order by fa.x) as groups
        from faces fa join files f on f.content_hash = fa.content_hash
        where f.path not like '%.jpg' or f.path ~ '(biden|harris|obama)'
        group by f.path order by f.path`),
    );
    const g = Object.fromEntries(r.rows.map((x) => [path.basename(x.path, '.jpg'), x.groups]));
    expect(g['biden-2013']).toEqual(g['biden-2021']);
    expect(g['harris-ag']).toEqual(g['harris-vp']);
    expect(g['biden-2013']).not.toEqual(g['harris-ag']);
    expect(g['obama-family']).toHaveLength(4);
  }, 300_000);
});
