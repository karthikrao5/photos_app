import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withLibrary } from '../../src/db/scope.ts';
import { createEditService } from '../../src/library/edits.ts';
import { createLibrariesService } from '../../src/library/libraries.ts';
import {
  createMembersService,
  MemberError,
  RedeemError,
  redeemLibraryInvite,
} from '../../src/library/members.ts';

/**
 * Members, library invites and leaving (ADR-0013) against Postgres, as the app role (row-level
 * security applies). Each test uses a library of its own.
 */
const owner = createDb(inject('testDatabaseUrl'));
const app = createDb(inject('appTestDatabaseUrl'));
const scoped = scopedDb();
const members = createMembersService(scoped);
const libraries = createLibrariesService(scoped);
afterAll(async () => {
  await owner.pool.end();
  await app.pool.end();
});

const uniq = () => randomUUID().slice(0, 8);
async function account(name = `user-${uniq()}`) {
  const id = randomUUID();
  await owner.db.execute(
    sql`insert into accounts (id, email, name) values (${id}, ${`${name}@example.com`}, ${name})`,
  );
  return id;
}
/** An approved library with `admin` as its admin. */
async function library(admin: string, status: 'approved' | 'pending' = 'approved') {
  const id = randomUUID();
  await owner.db.execute(sql`
    insert into libraries (id, name, status, approved_at, created_by_account_id)
    values (${id}, ${`Lib ${uniq()}`}, ${status}, ${status === 'approved' ? new Date() : null}, ${admin})`);
  if (status === 'approved') {
    await owner.db.execute(
      sql`insert into memberships (library_id, account_id, role) values (${id}, ${admin}, 'admin')`,
    );
  }
  return id;
}
const as = <T>(lib: string, acct: string, fn: () => Promise<T>) =>
  withLibrary(app.pool, lib, acct, fn);
const roleIn = (lib: string, acct: string) =>
  as(lib, acct, async () => (await libraries.access(lib, acct)).role);
async function invite(
  lib: string,
  admin: string,
  opts: { role?: 'admin' | 'editor' | 'viewer'; days?: number; maxUses?: number | null } = {},
) {
  return as(lib, admin, () =>
    members.createInvite(
      {
        role: opts.role ?? 'viewer',
        expiresInDays: opts.days ?? 7,
        maxUses: opts.maxUses === undefined ? 1 : opts.maxUses,
      },
      admin,
    ),
  );
}
const redeem = (acct: string, code: string) => redeemLibraryInvite(app.pool, acct, code);
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'joined',
    (err: unknown) => (err instanceof RedeemError ? err.reason : `unexpected: ${String(err)}`),
  );

let alice: string;
beforeAll(async () => {
  alice = await account('alice');
});

describe('library invites (D13.2)', () => {
  it('joins with the invite’s role, by code in any case or spacing, and records who joined', async () => {
    const lib = await library(alice);
    const bob = await account('bob');
    const { code, invite: created } = await invite(lib, alice, { role: 'editor' });
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(created).toMatchObject({ role: 'editor', status: 'active', uses: 0, maxUses: 1 });

    expect(await redeem(bob, ` ${code.toLowerCase().replaceAll('-', ' ')} `)).toEqual({
      libraryId: lib,
      joined: true,
    });
    expect(await roleIn(lib, bob)).toBe('editor');
    const [listed] = await as(lib, alice, () => members.listInvites());
    expect(listed).toMatchObject({
      status: 'used_up',
      uses: 1,
      createdBy: 'alice',
      joined: [{ name: 'bob' }],
    });
  });

  it('two people redeeming a single-use invite at once: exactly one joins', async () => {
    const lib = await library(alice);
    const [b, c] = [await account(), await account()];
    const { code } = await invite(lib, alice, { maxUses: 1 });
    const results = await Promise.all([refusal(redeem(b, code)), refusal(redeem(c, code))]);
    expect(results.sort()).toEqual(['joined', 'used_up']);
    const n = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int n from memberships where library_id = ${lib}`,
    );
    expect(n.rows[0]!.n).toBe(2);
  });

  it('refuses expired, revoked, used-up and unknown codes, each with its reason', async () => {
    const lib = await library(alice);
    const bob = await account();
    const expired = await invite(lib, alice);
    await owner.db.execute(
      sql`update library_invites set expires_at = now() - interval '1 minute' where id = ${expired.invite.id}`,
    );
    const revoked = await invite(lib, alice);
    await as(lib, alice, () => members.revokeInvite(revoked.invite.id));
    const used = await invite(lib, alice, { maxUses: 1 });
    await redeem(await account(), used.code);

    expect(await refusal(redeem(bob, expired.code))).toBe('expired');
    expect(await refusal(redeem(bob, revoked.code))).toBe('revoked');
    expect(await refusal(redeem(bob, used.code))).toBe('used_up');
    expect(await refusal(redeem(bob, 'ZZZZ-ZZZZ-ZZZZ'))).toBe('not_found');
    expect(await refusal(redeem(bob, 'not a code'))).toBe('not_found');
    expect(await roleIn(lib, bob)).toBeNull();
  });

  it('refuses an invite to a pending library', async () => {
    const lib = await library(alice);
    const { code } = await invite(lib, alice);
    await owner.db.execute(sql`update libraries set status = 'pending' where id = ${lib}`);
    expect(await refusal(redeem(await account(), code))).toBe('library_pending');
    await owner.db.execute(sql`update libraries set status = 'approved' where id = ${lib}`);
  });

  it('redeeming as a member changes nothing, and doesn’t use the invite up', async () => {
    const lib = await library(alice);
    const { code, invite: inv } = await invite(lib, alice, { role: 'admin', maxUses: 1 });
    expect(await redeem(alice, code)).toEqual({ libraryId: lib, joined: false });
    const [row] = (
      await owner.db.execute<{ uses: number }>(
        sql`select uses from library_invites where id = ${inv.id}`,
      )
    ).rows;
    expect(row!.uses).toBe(0);
  });

  it('unlimited invites keep working until they expire or are revoked; revoking keeps who joined', async () => {
    const lib = await library(alice);
    const { code, invite: inv } = await invite(lib, alice, { maxUses: null });
    const joined = [await account(), await account(), await account()];
    for (const a of joined) expect((await redeem(a, code)).joined).toBe(true);
    await as(lib, alice, () => members.revokeInvite(inv.id));
    expect(await refusal(redeem(await account(), code))).toBe('revoked');
    for (const a of joined) expect(await roleIn(lib, a)).toBe('viewer');
  });

  it('another library’s admin can’t see or revoke the invites', async () => {
    const lib = await library(alice);
    const carol = await account();
    const other = await library(carol);
    const { invite: inv } = await invite(lib, alice);
    expect(await as(other, carol, () => members.listInvites())).toEqual([]);
    await expect(as(other, carol, () => members.revokeInvite(inv.id))).rejects.toBeInstanceOf(
      MemberError,
    );
  });
});

describe('roles and removing members (D13.1)', () => {
  it('a demoted or removed member’s next request sees the new role, or none', async () => {
    const lib = await library(alice);
    const bob = await account();
    await redeem(bob, (await invite(lib, alice, { role: 'editor' })).code);
    await as(lib, alice, () => members.setRole(bob, 'viewer'));
    expect(await roleIn(lib, bob)).toBe('viewer');
    await as(lib, alice, () => members.remove(bob));
    expect(await roleIn(lib, bob)).toBeNull();
    const listed = await as(lib, alice, () => members.list(alice));
    expect(listed.map((m) => m.accountId)).toEqual([alice]);
    expect(listed[0]).toMatchObject({ role: 'admin', you: true });
  });

  it('the last admin can’t be demoted, removed or leave', async () => {
    const lib = await library(alice);
    for (const attempt of [() => members.setRole(alice, 'editor'), () => members.remove(alice)]) {
      await expect(as(lib, alice, attempt)).rejects.toMatchObject({ code: 'last_admin' });
    }
    expect(await roleIn(lib, alice)).toBe('admin');
  });

  it('two admins demoting each other at once: one demotion wins, an admin remains', async () => {
    const lib = await library(alice);
    const bob = await account();
    await redeem(bob, (await invite(lib, alice, { role: 'admin' })).code);
    const results = await Promise.allSettled([
      as(lib, alice, () => members.setRole(bob, 'viewer')),
      as(lib, bob, () => members.setRole(alice, 'viewer')),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const admins = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int n from memberships where library_id = ${lib} and role = 'admin'`,
    );
    expect(admins.rows[0]!.n).toBe(1);
  });

  it('the database itself refuses to leave an approved library without an admin', async () => {
    const lib = await library(alice);
    await expect(
      owner.db.execute(
        sql`update memberships set role = 'viewer' where library_id = ${lib} and account_id = ${alice}`,
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'library_keeps_an_admin' } });
    // Deleting the library takes its memberships with it.
    await owner.db.execute(sql`delete from libraries where id = ${lib}`);
  });
});

describe('leaving (D13.3)', () => {
  it('ends access at once, forgets it as the library `/` opens, and rejoining needs a new invite', async () => {
    const lib = await library(alice);
    const bob = await account();
    const { code } = await invite(lib, alice, { maxUses: 1 });
    await redeem(bob, code);
    await as(lib, bob, () => libraries.open(lib, bob));
    await as(lib, bob, () => members.remove(bob));
    expect(await roleIn(lib, bob)).toBeNull();
    const [acct] = (
      await owner.db.execute<{ last_library_id: string | null }>(
        sql`select last_library_id from accounts where id = ${bob}`,
      )
    ).rows;
    expect(acct!.last_library_id).toBeNull();
    expect(await refusal(redeem(bob, code))).toBe('used_up');
    await redeem(bob, (await invite(lib, alice)).code);
    expect(await roleIn(lib, bob)).toBe('viewer');
  });
});

describe('history shows who made each change (D13.1)', () => {
  it('names the member, and a former member without a name', async () => {
    const lib = await library(alice);
    const bob = await account('bobby');
    await redeem(bob, (await invite(lib, alice, { role: 'editor' })).code);
    const edits = createEditService(scoped, 'UTC');
    await as(lib, bob, () =>
      scoped.execute(
        sql`insert into edit_operations (kind, summary, item_count) values ('edit', 'Tagged', 1)`,
      ),
    );
    const by = async () => (await as(lib, alice, () => edits.recent(1)))[0]!.by;
    expect(await by()).toBe('bobby');
    await as(lib, alice, () => members.remove(bob));
    expect(await by()).toBeNull();
  });
});
