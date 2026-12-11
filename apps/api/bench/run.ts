/**
 * Scale benchmarks (plan chunk 12, D1.2). Run after `pnpm seed:perf`:
 *
 *   pnpm bench [--runs 20] [--json out.json] [--library <id>]
 *
 * Calls go through the real HTTP app (routing, validation, serialization, role checks) with a
 * session for one of the library's admins, against the dev database, using the same requests the web app makes. Exits non-zero
 * if any target is missed.
 */
import { peopleView } from '../src/faces/faces.ts';
import { createTextEmbedder, modelsDir } from '../src/similarity/clip.ts';
import { writeFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { buildApp } from '../src/app.ts';
import { createAccountStore } from '../src/auth/accounts.ts';
import { createSessionStore } from '../src/auth/sessions.ts';
import { createDb } from '../src/db/client.ts';
import { createBrowseApi } from '../src/library/browse.ts';
import { createCurationApi } from '../src/library/curation.ts';
import { originalStoreFor } from '../src/storage/originals-config.ts';
import { createOriginals } from '../src/library/originals.ts';
import { createBlobStore } from '../src/storage/blob-store.ts';
import { adminDatabaseUrl, loadConfig, storageSettings } from '../src/config.ts';
import { scopedDb, withAccount, withLibrary } from '../src/db/scope.ts';
import { createLibrariesService } from '../src/library/libraries.ts';
import type { InLibrary } from '../src/routes/scoping.ts';
import { pickLibrary } from '../scripts/library-arg.ts';

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const RUNS = Number(flag('--runs')) || 20;
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const admin = createDb(adminDatabaseUrl(config));
const library = await pickLibrary(admin.db, args);
await admin.pool.end();
if (!library.adminAccountId) throw new Error(`Library "${library.name}" has no admin.`);
const lib = scopedDb();
const blob = createBlobStore(storageSettings(config));
const originals = createOriginals(
  lib,
  originalStoreFor(config, blob),
  config.PHOTOS_SOURCE_DIR,
  config.PHOTOS_UPLOADS_DIR,
);
const inLibrary: InLibrary = (id, accountId, fn) => withLibrary(pool, id, accountId, fn);

const total = (
  await inLibrary(library.id, library.adminAccountId, () =>
    lib.execute<{ n: number }>(sql`select count(*)::int n from items`),
  )
).rows[0]!.n;
if (total < 90_000) {
  console.error(`Only ${total} items: run \`pnpm seed:perf\` first.`);
  process.exit(1);
}

// The real app, with a session minted directly for the library's admin (no sign-in needed).
const sessions = createSessionStore(db);
const unused = new Proxy(
  {},
  { get: () => () => Promise.reject(new Error('not used in bench')) },
) as never;
const app = await buildApp({
  inLibrary,
  libraries: createLibrariesService(lib),
  libraryHealth: unused,
  config,
  checks: unused,
  auth: {
    sessions,
    accounts: createAccountStore(pool, db),
    oidc: unused,
    cookieSecret: 'bench',
    publicUrl: 'http://localhost',
    inAccount: (accountId, fn) => withAccount(pool, accountId, fn),
  },
  library: unused,
  browse: createBrowseApi(
    lib,
    originals,
    blob,
    undefined,
    createTextEmbedder(modelsDir(process.env.MODELS_DIR)),
  ),
  curation: createCurationApi(lib, config.TZ),
  organize: unused,
  maintenance: unused,
  share: { enabled: false, invites: unused, sessions, browse: unused, redeem: unused },
  members: { members: unused, redeem: unused, publicUrl: 'http://localhost' },
  uploads: unused,
  analysis: unused,
  faces: {
    progress: unused,
    setEnabled: unused,
    people: (opts) => peopleView(lib, opts),
    actions: unused,
    crop: unused,
  },
  suggestions: unused,
});
const { token } = await sessions.create({ accountId: library.adminAccountId }, 'bench');
const headers = {
  cookie: `photos_session=${token}`,
  origin: 'http://localhost',
  host: 'localhost',
};

async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  url = url.replace(/^\/api\//, `/api/libraries/${library.id}/`);
  const res = await app.inject({ method, url, payload, headers });
  if (res.statusCode >= 400)
    throw new Error(`${method} ${url} → ${res.statusCode} ${res.body.slice(0, 200)}`);
  return res.json();
}

interface Result {
  name: string;
  target: number;
  runs: number;
  p50: number;
  p95: number;
  max: number;
  pass: boolean;
  note?: string;
}
const results: Result[] = [];

async function measure(
  name: string,
  target: number,
  runs: number,
  fn: (i: number) => Promise<void>,
  opts: { warmup?: number; after?: (i: number) => Promise<void>; note?: string } = {},
) {
  for (let i = 0; i < (opts.warmup ?? 2); i++) {
    await fn(-1 - i);
    await opts.after?.(-1 - i);
  }
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn(i);
    times.push(performance.now() - t);
    await opts.after?.(i);
  }
  times.sort((a, b) => a - b);
  const pct = (p: number) =>
    times[Math.min(times.length - 1, Math.ceil((p / 100) * times.length) - 1)]!;
  const r = {
    name,
    target,
    runs,
    p50: Math.round(pct(50)),
    p95: Math.round(pct(95)),
    max: Math.round(times.at(-1)!),
    pass: pct(95) < target,
    note: opts.note,
  };
  results.push(r);
  console.log(
    `${r.pass ? '✓' : '✗'} ${name.padEnd(46)} p50 ${String(r.p50).padStart(5)} ms  p95 ${String(r.p95).padStart(5)} ms  (target < ${target} ms)`,
  );
}

console.log(`Benchmarking at ${total.toLocaleString()} items, ${RUNS} runs each\n`);

// ---- Timeline (D5.3): the index, the first chunk of days, and jumping to a month ----
const index = (await call('GET', '/api/timeline/index')) as {
  days: { day: string; count: number }[];
};
/** Whole days from `start` adding up to about `size` items, like the web's chunks. */
function chunkFrom(start: number, size = 300) {
  let n = 0;
  let end = start;
  while (end < index.days.length - 1 && n < size) n += index.days[end++]!.count;
  return { from: index.days[start]!.day, to: index.days[Math.max(start, end - 1)]!.day };
}
await measure('Timeline: index (days and counts)', 150, RUNS, async () => {
  await call('GET', '/api/timeline/index');
});
await measure('Timeline: first page (first ~300 items)', 150, RUNS, async () => {
  const c = chunkFrom(0);
  await call('GET', `/api/timeline/days?from=${c.from}&to=${c.to}`);
});
const months = [...new Set(index.days.map((d) => d.day.slice(0, 7)))];
await measure('Timeline: jump to a month (whole month)', 150, RUNS, async (i) => {
  const m = months[Math.abs(i * 37) % months.length]!;
  const inMonth = index.days.filter((d) => d.day.startsWith(m));
  await call('GET', `/api/timeline/days?from=${inMonth[0]!.day}&to=${inMonth.at(-1)!.day}`);
});

// ---- Search (D5.4): first page of 500, with the total ----
const queries = [
  'beach',
  'tag:beach',
  'person:Anna date:2019',
  'album:"Album 3: christmas"',
  'morning walk',
  'camera:iphone has:location',
  'folder:perf-seed/2020',
  'fav -tag:work',
  'lisbon',
  'caption',
  'place:lisbon',
  'category:food',
];
for (const q of queries) {
  await measure(`Search: ${q}`, 300, Math.max(5, Math.floor(RUNS / 2)), async () => {
    await call('GET', `/api/lists/search?q=${encodeURIComponent(q)}&offset=0&limit=500`);
  });
}

// ---- People (ADR-0016, D16.2; plan A14): curated and recognized, and the People view ----
for (const q of ['person:Anna', 'person:Ben date:2020', 'chloe']) {
  await measure(`People: search ${q}`, 300, Math.max(5, Math.floor(RUNS / 2)), async () => {
    await call('GET', `/api/lists/search?q=${encodeURIComponent(q)}&offset=0&limit=500`);
  });
}
await measure('People: the People view', 500, Math.max(5, Math.floor(RUNS / 2)), async () => {
  await call('GET', '/api/people/overview');
});

// ---- Ranked search (ADR-0016, D16.4, D16.5; plan target < 500 ms) ----
const [anyItem] = (
  (await call('GET', '/api/lists/search?q=fav&offset=0&limit=1')) as { items: { id: string }[] }
).items;
// The first description loads the text model; time it apart from the target.
await call('GET', `/api/lists/search?q=${encodeURIComponent('shows:warmup')}&limit=1`);
for (const q of [
  'shows:"dog on a beach"',
  'shows:"birthday cake" date:2019',
  `similar:${anyItem!.id}`,
  `similar:${anyItem!.id} tag:beach`,
]) {
  await measure(
    `Ranked: ${q.replace(/[0-9a-f-]{36}/, '<item>')}`,
    500,
    Math.max(5, Math.floor(RUNS / 2)),
    async () => {
      await call('GET', `/api/lists/search?q=${encodeURIComponent(q)}&offset=0&limit=500`);
    },
  );
}

// Seeded photos share a few contents, so the searches above rank few distinct vectors. This
// times the exact ranking of 100k distinct image embeddings by itself (one connection, a
// temp table: no parallel workers), the part a real 100k library adds.
{
  const raw = createDb(adminDatabaseUrl(config));
  const c = await raw.pool.connect();
  try {
    await c.query(`create temp table bench_vectors as
      select n, (select array_agg(random() - 0.5) from generate_series(1, 512) g where t.n is not null)::halfvec(512) as e
      from generate_series(1, 100000) t(n)`);
    await c.query('analyze bench_vectors');
    await measure('Ranked: 100k distinct embeddings, exact', 300, 5, async () => {
      await c.query(
        'select n from bench_vectors order by e <=> (select e from bench_vectors where n = 5) limit 500',
      );
    });
  } finally {
    c.release();
    await raw.pool.end();
  }
}

// ---- Counts (D4.1): the navigation's Inbox/Trash/Missing badges ----
await measure('Counts (Inbox, Trash, rejected, missing)', 50, RUNS, async () => {
  await call('GET', '/api/counts');
});

// ---- Bulk edit and undo (D4.3, D4.4) ----
const ids = (
  await inLibrary(library.id, library.adminAccountId, () =>
    lib.execute<{ id: string }>(
      sql`select id from items where trashed_at is null order by random() limit 10000`,
    ),
  )
).rows.map((r) => r.id);
const BULK_RUNS = Math.max(3, Math.floor(RUNS / 4));
let lastOp: string | null = null;
const opIds: string[] = [];
await measure(
  'Bulk edit: add a tag to 10,000 items',
  2000,
  BULK_RUNS,
  async (i) => {
    const r = (await call('POST', '/api/edits', {
      selection: { ids },
      addTags: [`bench-${i < 0 ? 'warm' : i}`],
    })) as { operation: { id: string } };
    lastOp = r.operation.id;
  },
  { warmup: 1, after: async () => void opIds.push(lastOp!) },
);
await measure(
  'Undo of that edit (10,000 items)',
  2000,
  BULK_RUNS,
  async () => {
    await call('POST', `/api/edits/${opIds.pop()}/undo`);
  },
  { warmup: 1 },
);
await measure(
  'Bulk edit: favorite + date shift on 10,000 items',
  2000,
  BULK_RUNS,
  async () => {
    const r = (await call('POST', '/api/edits', {
      selection: { ids },
      set: { favorite: true },
      shiftMinutes: 60,
    })) as { operation: { id: string } };
    lastOp = r.operation.id;
  },
  {
    warmup: 1,
    after: async () => {
      await call('POST', `/api/edits/${lastOp}/undo`);
    },
  },
);

// ---- Select all, then a bulk action: server time for the whole library ----
let allOp = '';
await measure(
  'Select all (~100k) → add a tag',
  // Not a plan target (that is "responsive in the UI", checked in the browser); a regression guard.
  15_000,
  2,
  async () => {
    const r = (await call('POST', '/api/edits', {
      selection: { query: { view: 'timeline' } },
      addTags: ['bench-all'],
    })) as { operation: { id: string } };
    allOp = r.operation.id;
  },
  {
    warmup: 0,
    after: async () => {
      await call('POST', `/api/edits/${allOp}/undo`);
    },
    note: 'The UI selects by query (no id list) and shows progress; this is the server time.',
  },
);

// Clean up bench tags and the history the bench created.
await inLibrary(library.id, library.adminAccountId, async () => {
  await lib.execute(sql`delete from tags where name like 'bench-%'`);
  await lib.execute(sql`delete from edit_operations where summary like '%bench-%'`);
});
await sessions.revoke(token);

const out = flag('--json');
if (out)
  writeFileSync(
    out,
    JSON.stringify({ items: total, at: new Date().toISOString(), results }, null, 2),
  );
const failed = results.filter((r) => !r.pass);
console.log(failed.length ? `\n✗ ${failed.length} target(s) missed` : '\n✓ all targets met');
await app.close();
await pool.end();
process.exit(failed.length ? 1 : 0);
