import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, inject, it } from 'vitest';
import {
  approveLibrary,
  CommandError,
  declineLibrary,
  findAccount,
  listActions,
  relinkAccount,
  setAccountDisabled,
  setQuota,
} from '../../src/admin/commands.ts';
import { createAccountStore } from '../../src/auth/accounts.ts';
import { createSessionStore } from '../../src/auth/sessions.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withAccount, withLibrary } from '../../src/db/scope.ts';
import { createLibrariesService, LibraryRequestPendingError } from '../../src/library/libraries.ts';
import { OTHER_LIBRARY_ID, TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';

/**
 * Accounts, library requests and server commands against Postgres (ADR-0010, ADR-0011). The
 * app's side runs as the app role, under row-level security; server commands as the owner.
 */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const scoped = scopedDb();
const accounts = createAccountStore(app.pool, app.db);
const libraries = createLibrariesService(scoped);
afterAll(async () => {
  await owner.pool.end();
  await app.pool.end();
});

const ISSUER = 'https://idp.test/';
const uniq = () => randomUUID().slice(0, 8);
const identity = (sub: string, email: string) => ({
  issuer: ISSUER,
  subject: sub,
  email,
  name: null,
});
async function newAccount(email = `${uniq()}@example.com`) {
  const r = await accounts.signIn(identity(`sub-${uniq()}`, email));
  if ('disabled' in r) throw new Error('disabled');
  return r.accountId;
}
const inAccount = <T>(id: string, fn: () => Promise<T>) => withAccount(app.pool, id, fn);

describe('accounts are tied to identities, not emails (ADR-0011, D11.1)', () => {
  it('the first sign-in creates the account; the same identity with a new email keeps it', async () => {
    const sub = `sub-${uniq()}`;
    const first = await accounts.signIn(identity(sub, 'old@example.com'));
    expect(first).toMatchObject({ created: true });
    const again = await accounts.signIn(identity(sub, 'new@example.com'));
    expect(again).toEqual({
      accountId: (first as { accountId: string }).accountId,
      created: false,
    });
    const [row] = (
      await owner.db.execute<{ email: string }>(
        sql`select email from accounts where id = ${(first as { accountId: string }).accountId}`,
      )
    ).rows;
    expect(row!.email).toBe('new@example.com');
  });

  it('a new identity with an existing email gets a new account', async () => {
    const email = `${uniq()}@example.com`;
    const a = await newAccount(email);
    const b = await newAccount(email);
    expect(a).not.toBe(b);
  });

  it('concurrent first sign-ins of one identity create one account', async () => {
    const sub = `sub-${uniq()}`;
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => accounts.signIn(identity(sub, `${sub}@example.com`))),
    );
    const ids = new Set(results.map((r) => (r as { accountId: string }).accountId));
    expect(ids.size).toBe(1);
    const n = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int n from accounts where email = ${`${sub}@example.com`}`,
    );
    expect(n.rows[0]!.n).toBe(1);
  });

  it('a disabled account can’t sign in and isn’t active', async () => {
    const id = await newAccount();
    await setAccountDisabled(owner.db, id, true);
    const sub = (
      await owner.db.execute<{ subject: string }>(
        sql`select subject from identities where account_id = ${id}`,
      )
    ).rows[0]!.subject;
    expect(await accounts.signIn(identity(sub, 'x@example.com'))).toEqual({ disabled: true });
    expect(await accounts.active(id)).toBeNull();
    await setAccountDisabled(owner.db, id, false);
    expect(await accounts.active(id)).toEqual({ id });
  });
});

describe('row-level security on account data (ADR-0010, D10.5)', () => {
  it('an account sees itself and its libraries, never other accounts or their libraries', async () => {
    const a = await newAccount();
    const b = await newAccount();
    const visible = await inAccount(a, async () => ({
      accounts: (await scoped.execute<{ id: string }>(sql`select id from accounts`)).rows,
      memberships: (await scoped.execute(sql`select 1 from memberships`)).rows.length,
      libraries: (await scoped.execute(sql`select 1 from libraries`)).rows.length,
    }));
    expect(visible.accounts.map((r) => r.id)).toEqual([a]);
    expect(visible.memberships).toBe(0);
    expect(visible.libraries).toBe(0);
    expect(b).toBeTruthy();
  });

  it('a library scope shows its own members, and no other library’s', async () => {
    const member = await newAccount();
    await owner.db.execute(
      sql`insert into memberships (library_id, account_id, role) values (${OTHER_LIBRARY_ID}, ${member}, 'viewer')`,
    );
    const seen = await withLibrary(app.pool, TEST_LIBRARY_ID, TEST_ACCOUNT_ID, async () =>
      (await scoped.execute<{ id: string }>(sql`select id from accounts`)).rows.map((r) => r.id),
    );
    expect(seen).toContain(TEST_ACCOUNT_ID);
    expect(seen).not.toContain(member);
  });

  it('access() reports the role in this library only, and nothing for a pending one', async () => {
    const viewer = await newAccount();
    await owner.db.execute(
      sql`insert into memberships (library_id, account_id, role) values (${TEST_LIBRARY_ID}, ${viewer}, 'viewer')`,
    );
    const role = (lib: string, acct: string) =>
      withLibrary(app.pool, lib, acct, () => libraries.access(lib, acct));
    expect(await role(TEST_LIBRARY_ID, viewer)).toEqual({ active: true, role: 'viewer' });
    expect(await role(OTHER_LIBRARY_ID, viewer)).toEqual({ active: true, role: null });

    const pending = await inAccount(viewer, () => libraries.request(viewer, 'Pending one'));
    expect(await role(pending.id, viewer)).toEqual({ active: true, role: null });
    await declineLibrary(owner.db, pending.id);
  });
});

describe('asking for a library and approving it (ADR-0010 D10.3, ADR-0011 D11.2)', () => {
  it('raises one open server action, which the app can’t read back', async () => {
    const id = await newAccount('asker@example.com');
    const lib = await inAccount(id, () => libraries.request(id, `Family ${uniq()}`));
    await expect(inAccount(id, () => libraries.request(id, 'Second'))).rejects.toBeInstanceOf(
      LibraryRequestPendingError,
    );
    const actions = (await listActions(owner.db)).filter((a) => a.libraryId === lib.id);
    expect(actions).toMatchObject([
      {
        kind: 'library_approval',
        status: 'open',
        summary: expect.stringContaining('asker@example.com'),
      },
    ]);
    await expect(app.db.execute(sql`select * from server_actions`)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    const me = await inAccount(id, () => accounts.me(id));
    expect(me.pending).toMatchObject([{ id: lib.id }]);
    expect(me.libraries).toEqual([]);
    await declineLibrary(owner.db, lib.id);
  });

  it('approval makes the creator admin, applies the default quota and resolves the action', async () => {
    const id = await newAccount('creator@example.com');
    const lib = await inAccount(id, () => libraries.request(id, 'Approved'));
    const r = await approveLibrary(owner.db, lib.id, 200e9);
    expect(r).toEqual({ name: 'Approved', adminEmail: 'creator@example.com' });
    const me = await inAccount(id, () => accounts.me(id));
    expect(me.libraries).toEqual([{ id: lib.id, name: 'Approved', role: 'admin' }]);
    expect(me.pending).toEqual([]);
    const [q] = (
      await owner.db.execute<{ quota_bytes: string }>(
        sql`select quota_bytes from libraries where id = ${lib.id}`,
      )
    ).rows;
    expect(Number(q!.quota_bytes)).toBe(200e9);
    // Every library can receive uploads (ADR-0012, D12.1).
    const src = await owner.db.execute<{ kind: string; name: string }>(
      sql`select kind, name from sources where library_id = ${lib.id}`,
    );
    expect(src.rows).toEqual([{ kind: 'upload', name: 'Uploads' }]);
    const all = (await listActions(owner.db, { all: true })).filter((a) => a.libraryId === lib.id);
    expect(all).toMatchObject([{ status: 'done', resolvedBy: 'libraries:approve' }]);
    expect((await listActions(owner.db)).some((a) => a.libraryId === lib.id)).toBe(false);
    await expect(approveLibrary(owner.db, lib.id, null)).rejects.toBeInstanceOf(CommandError);
    await setQuota(owner.db, lib.id, null);
  });

  it('declining removes the library and records the action as declined; the creator can ask again', async () => {
    const id = await newAccount();
    const lib = await inAccount(id, () => libraries.request(id, 'Declined'));
    await declineLibrary(owner.db, lib.id);
    const gone = await owner.db.execute(sql`select 1 from libraries where id = ${lib.id}`);
    expect(gone.rows).toEqual([]);
    const action = (await listActions(owner.db, { all: true })).find(
      (a) => a.summary.includes('"Declined"') && a.status === 'declined',
    );
    expect(action).toMatchObject({ resolvedBy: 'libraries:decline', libraryId: null });
    const again = await inAccount(id, () => libraries.request(id, 'Again'));
    await declineLibrary(owner.db, again.id);
  });
});

describe('other server commands (D11.2)', () => {
  it('disabling ends the account’s sessions', async () => {
    const id = await newAccount();
    const sessions = createSessionStore(owner.db);
    const { token } = await sessions.create({ accountId: id });
    await setAccountDisabled(owner.db, id, true);
    expect(await sessions.resolve(token)).toBeNull();
  });

  it('finds accounts by email or id, and refuses an ambiguous email', async () => {
    const email = `${uniq()}@Example.com`;
    const id = await newAccount(email);
    expect((await findAccount(owner.db, email.toLowerCase())).id).toBe(id);
    expect((await findAccount(owner.db, id)).email).toBe(email);
    await newAccount(email);
    await expect(findAccount(owner.db, email)).rejects.toThrow('give one of their ids');
    await expect(findAccount(owner.db, 'nobody@example.com')).rejects.toBeInstanceOf(CommandError);
  });

  it('relinking moves the account to a new identity and refuses one that’s taken', async () => {
    const id = await newAccount();
    const sub = `new-${uniq()}`;
    await relinkAccount(owner.db, id, 'https://other-idp.test/', sub);
    const r = await accounts.signIn({
      issuer: 'https://other-idp.test/',
      subject: sub,
      email: 'x@example.com',
      name: null,
    });
    expect(r).toEqual({ accountId: id, created: false });
    const other = await newAccount();
    await expect(relinkAccount(owner.db, other, 'https://other-idp.test/', sub)).rejects.toThrow(
      'already belongs',
    );
  });
});
