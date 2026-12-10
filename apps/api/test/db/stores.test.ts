import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createOwnerStore } from '../../src/auth/owner.ts';
import { createSessionStore, SESSION_IDLE_TTL_MS } from '../../src/auth/sessions.ts';
import { createDb } from '../../src/db/client.ts';
import { TEST_LIBRARY_ID } from './ids.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
afterAll(() => pool.end());
beforeEach(async () => {
  await db.execute(sql`truncate owner, sessions, invites cascade`);
});

describe('owner store (Postgres)', () => {
  it('lets exactly one of several concurrent first-run setups win', async () => {
    const owner = createOwnerStore(db);
    const results = await Promise.all(['a', 'b', 'c', 'd'].map((h) => owner.setInitialPassword(h)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(['a', 'b', 'c', 'd']).toContain(await owner.getPasswordHash());
  });

  it('allows setup again after a server-side reset', async () => {
    const owner = createOwnerStore(db);
    expect(await owner.setInitialPassword('first')).toBe(true);
    expect(await owner.setInitialPassword('second')).toBe(false);
    await owner.clearPassword();
    expect(await owner.getPasswordHash()).toBeNull();
    expect(await owner.setInitialPassword('third')).toBe(true);
    expect(await owner.getPasswordHash()).toBe('third');
  });

  it('enforces a single owner row', async () => {
    await expect(db.execute(sql`insert into owner (id) values (2)`)).rejects.toThrow();
  });
});

describe('session store (Postgres)', () => {
  it('stores only a hash of the token', async () => {
    const store = createSessionStore(db);
    const { token } = await store.create('owner', 'test-agent');
    const rows = await db.execute<{ token_hash: string }>(sql`select token_hash from sessions`);
    expect(rows.rows[0]!.token_hash).not.toBe(token);
    expect((await store.resolve(token))?.session.kind).toBe('owner');
  });

  it('slides the expiry forward on use, at most hourly', async () => {
    const store = createSessionStore(db);
    const { token, session } = await store.create('owner');
    const soon = new Date(session.createdAt.getTime() + 10 * 60_000);
    expect((await store.resolve(token, soon))?.touched).toBe(false);

    const later = new Date(session.createdAt.getTime() + 2 * 60 * 60_000);
    const slid = await store.resolve(token, later);
    expect(slid?.touched).toBe(true);
    expect(slid?.session.expiresAt.getTime()).toBe(later.getTime() + SESSION_IDLE_TTL_MS);
  });

  it('expires after 30 days without use, and purges expired sessions', async () => {
    const store = createSessionStore(db);
    const { token, session } = await store.create('owner');
    const after = new Date(session.createdAt.getTime() + SESSION_IDLE_TTL_MS + 1000);
    expect(await store.resolve(token, after)).toBeNull();
    expect(await store.purgeExpired(after)).toBe(1);
  });

  it('revokes one session or all owner sessions', async () => {
    const store = createSessionStore(db);
    const a = await store.create('owner');
    const b = await store.create('owner');
    const [inv] = (
      await db.execute<{ id: string }>(
        sql`insert into invites (label, code_hash) values ('t', 'h') returning id`,
      )
    ).rows;
    await expect(store.create('viewer')).rejects.toThrow('need an invite');
    const v = await store.create('viewer', undefined, {
      inviteId: inv!.id,
      libraryId: TEST_LIBRARY_ID,
    });
    await store.revoke(a.token);
    expect(await store.resolve(a.token)).toBeNull();
    await store.revokeAllOwner();
    expect(await store.resolve(b.token)).toBeNull();
    expect(await store.resolve(v.token)).not.toBeNull();
  });
});
