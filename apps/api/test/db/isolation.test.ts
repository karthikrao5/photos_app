import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { inParallel, NoLibraryScopeError, scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { createLibrariesService } from '../../src/library/libraries.ts';
import { buildTestApp } from '../helpers.ts';
import { OTHER_LIBRARY_ID, TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

/**
 * Library isolation (ADR-0010, D10.5): the app connects as a role that row-level security
 * applies to, and only a library scope lets it see or write that library's rows.
 */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const lib = scopedDb();
const metadata = createMetadataReader(2);
const inA = <T>(fn: () => Promise<T>) => withLibrary(app.pool, TEST_LIBRARY_ID, null, fn);
const inB = <T>(fn: () => Promise<T>) => withLibrary(app.pool, OTHER_LIBRARY_ID, null, fn);

/**
 * Tables that belong to the installation, not to one library: no row-level security, and the
 * app never puts library contents in them. `server_actions` holds a library id but the app
 * role can only insert into it (D11.2).
 */
const INSTALLATION_TABLES = ['app_meta', 'backup_runs', 'identities', 'server_actions', 'sessions'];
/** Account data, with policies of their own (migration accounts): see test/db/accounts.test.ts. */
// device_passwords: each account sees only its own (policies on account_id; ADR-0011, D11.4).
const ACCOUNT_TABLES = ['accounts', 'libraries', 'memberships', 'device_passwords'];
/** Reference data with no library data, read-only for the app (ADR-0016, D16.3). */
const REFERENCE_TABLES = ['places'];

const a = libraryFixture(lib, metadata);
const b = libraryFixture(lib, metadata);

beforeEach(async () => {
  await owner.db.execute(
    sql`truncate items, files, folders, extracted_metadata, scan_runs, scan_entries, file_events, derivatives, tags, item_tags cascade`,
  );
  await a.attachFolder(owner.db, TEST_LIBRARY_ID);
  await b.attachFolder(owner.db, OTHER_LIBRARY_ID);
  await a.photo('a.jpg', 1);
  await b.photo('b1.jpg', 2);
  await b.photo('b2.jpg', 3);
  await inA(() => a.scan());
  await inB(() => b.scan());
});
afterEach(async () => {
  for (const f of [a, b]) await rm(f.root, { recursive: true, force: true });
});
afterAll(async () => {
  await metadata.close();
  await owner.pool.end();
  await app.pool.end();
});

const countItems = async () =>
  (await lib.execute<{ n: number }>(sql`select count(*)::int as n from items`)).rows[0]!.n;

describe('row-level security catalog', () => {
  it('protects every table with a library_id; the rest are account data or installation tables', async () => {
    const rows = await owner.db.execute<{
      table: string;
      rls: boolean;
      has_library: boolean;
      policies: number;
    }>(sql`
      select c.relname as table, c.relrowsecurity as rls,
        exists(select 1 from information_schema.columns k
               where k.table_schema = 'public' and k.table_name = c.relname
                 and k.column_name = 'library_id') as has_library,
        (select count(*)::int from pg_policies p
          where p.schemaname = 'public' and p.tablename = c.relname
            and p.policyname = 'library_isolation') as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`);
    const unprotected = rows.rows
      .filter(
        (r) =>
          !INSTALLATION_TABLES.includes(r.table) &&
          !ACCOUNT_TABLES.includes(r.table) &&
          !REFERENCE_TABLES.includes(r.table),
      )
      .filter((r) => !r.has_library || !r.rls || r.policies !== 1)
      .map((r) => r.table);
    expect(unprotected).toEqual([]);
    const byName = new Map(rows.rows.map((r) => [r.table, r]));
    for (const t of ACCOUNT_TABLES) expect(byName.get(t)?.rls, t).toBe(true);
    for (const t of INSTALLATION_TABLES) expect(byName.get(t)?.rls, t).toBe(false);
  });

  it('connects the app as a role that cannot bypass row-level security', async () => {
    const r = await app.db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});

describe('library scope', () => {
  it('shows each library only its own rows, and nothing without a scope', async () => {
    expect(await inA(countItems)).toBe(1);
    expect(await inB(countItems)).toBe(2);
    const bare = await app.db.execute<{ n: number }>(sql`select count(*)::int as n from items`);
    expect(bare.rows[0]!.n).toBe(0);
  });

  it('keeps the same photo in two libraries apart', async () => {
    await b.photo('same-as-a.jpg', 1);
    await inB(() => b.scan());
    expect(await inA(countItems)).toBe(1);
    expect(await inB(countItems)).toBe(3);
  });

  it('refuses writes into another library and cannot touch its rows', async () => {
    const [bItem] = (await inB(() => lib.execute<{ id: string }>(sql`select id from items`))).rows;
    await expect(
      inA(() =>
        lib.execute(sql`insert into tags (name, library_id) values ('x', ${OTHER_LIBRARY_ID})`),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } }); // insufficient_privilege: RLS
    const updated = await inA(() =>
      lib.execute(sql`update items set title = 'hijacked' where id = ${bItem!.id}`),
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await inA(() => lib.execute(sql`delete from items where id = ${bItem!.id}`));
    expect(deleted.rowCount).toBe(0);
    expect(await inB(countItems)).toBe(2);
  });

  it('cannot link a row to another library, even as the table owner', async () => {
    const [aItem] = (await inA(() => lib.execute<{ id: string }>(sql`select id from items`))).rows;
    const [bTag] = (
      await inB(() =>
        lib.execute<{ id: string }>(sql`insert into tags (name) values ('b-only') returning id`),
      )
    ).rows;
    // Composite references (library_id, parent id): RLS doesn't apply to the owner, these do.
    await expect(
      owner.db.execute(
        sql`insert into item_tags (library_id, item_id, tag_id)
            values (${TEST_LIBRARY_ID}, ${aItem!.id}, ${bTag!.id})`,
      ),
    ).rejects.toMatchObject({ cause: { code: '23503' } }); // foreign_key_violation
  });

  it('refuses library data outside a scope instead of running unscoped', async () => {
    await expect(countItems()).rejects.toThrow(NoLibraryScopeError);
  });

  it('returns connections to the pool without their library', async () => {
    const one = createDb(inject('appTestDatabaseUrl'));
    one.pool.options.max = 1;
    try {
      await withLibrary(one.pool, OTHER_LIBRARY_ID, null, countItems);
      const r = await one.db.execute<{ v: string }>(
        sql`select current_setting('app.library_id', true) as v`,
      );
      expect(r.rows[0]!.v).toBe('');
    } finally {
      await one.pool.end();
    }
  });

  it('runs parallel queries on sibling connections of the same library', async () => {
    const pid = sql`select pg_backend_pid() as pid`;
    const [n1, n2, p1, p2] = await inB(() =>
      inParallel(
        countItems,
        countItems,
        async () => (await lib.execute<{ pid: number }>(pid)).rows[0]!.pid,
        async () => (await lib.execute<{ pid: number }>(pid)).rows[0]!.pid,
      ),
    );
    expect([n1, n2]).toEqual([2, 2]);
    expect(p1).not.toBe(p2);
  });

  it('does not let a scope nest another library', async () => {
    await expect(inA(() => inB(countItems))).rejects.toThrow(/cannot contain/);
    expect(await inA(() => inA(countItems))).toBe(1);
  });
});

describe('library routes', () => {
  it('serve only the library in the URL; other ids are not found', async () => {
    const browse = createBrowseApi(lib, a.originals, a.blob);
    // Real role checks in each library's scope, for the seeded admin of both libraries.
    const { app: server, signInAs } = await buildTestApp({
      browse,
      inLibrary: (id, accountId, fn) => withLibrary(app.pool, id, accountId, fn),
      libraries: createLibrariesService(lib),
    });
    const { cookie } = await signInAs('admin', { accountId: TEST_ACCOUNT_ID });
    const get = (url: string) => server.inject({ url, headers: { cookie } });
    const [bItem] = (await inB(() => lib.execute<{ id: string }>(sql`select id from items`))).rows;

    expect((await get(`/api/libraries/${OTHER_LIBRARY_ID}/items/${bItem!.id}`)).statusCode).toBe(
      200,
    );
    expect((await get(`/api/libraries/${TEST_LIBRARY_ID}/items/${bItem!.id}`)).statusCode).toBe(
      404,
    );
    expect((await get(`/api/libraries/${TEST_LIBRARY_ID}/counts`)).json().inbox).toBe(1);
    expect((await get(`/api/libraries/${OTHER_LIBRARY_ID}/counts`)).json().inbox).toBe(2);

    const unknown = '33333333-3333-4333-8333-333333333333';
    expect((await get(`/api/libraries/${unknown}/counts`)).statusCode).toBe(404);
    expect((await get('/api/libraries/not-a-uuid/counts')).statusCode).toBe(400);

    const pending = '44444444-4444-4444-8444-444444444444';
    await owner.db.execute(
      sql`insert into libraries (id, name) values (${pending}, 'Pending') on conflict do nothing`,
    );
    expect((await get(`/api/libraries/${pending}/counts`)).statusCode).toBe(404);

    // Not a member: 404, like a library that doesn't exist. (Another admin stands in: a
    // library always keeps one.)
    const standIn = '55555555-5555-4555-8555-555555555555';
    await owner.db.execute(
      sql`insert into accounts (id, email) values (${standIn}, 'stand-in@example.com') on conflict do nothing`,
    );
    await owner.db.execute(
      sql`insert into memberships (library_id, account_id, role) values (${OTHER_LIBRARY_ID}, ${standIn}, 'admin') on conflict do nothing`,
    );
    await owner.db.execute(
      sql`delete from memberships where library_id = ${OTHER_LIBRARY_ID} and account_id = ${TEST_ACCOUNT_ID}`,
    );
    try {
      expect((await get(`/api/libraries/${OTHER_LIBRARY_ID}/counts`)).statusCode).toBe(404);
    } finally {
      await owner.db.execute(
        sql`insert into memberships (library_id, account_id, role) values (${OTHER_LIBRARY_ID}, ${TEST_ACCOUNT_ID}, 'admin')`,
      );
      await owner.db.execute(
        sql`delete from memberships where library_id = ${OTHER_LIBRARY_ID} and account_id = ${standIn}`,
      );
    }
  });
});
