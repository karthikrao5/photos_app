import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createSessionStore, SESSION_IDLE_TTL_MS } from '../../src/auth/sessions.ts';
import { createDb } from '../../src/db/client.ts';
import { TEST_ACCOUNT_ID, TEST_LIBRARY_ID } from './ids.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
afterAll(() => pool.end());
beforeEach(async () => {
  await db.execute(sql`truncate sessions, invites cascade`);
});

describe('session store (Postgres)', () => {
  it('stores only a hash of the token', async () => {
    const store = createSessionStore(db);
    const { token } = await store.create({ accountId: TEST_ACCOUNT_ID }, 'test-agent');
    const rows = await db.execute<{ token_hash: string }>(sql`select token_hash from sessions`);
    expect(rows.rows[0]!.token_hash).not.toBe(token);
    expect((await store.resolve(token))?.session).toMatchObject({
      kind: 'account',
      accountId: TEST_ACCOUNT_ID,
    });
  });

  it('slides the expiry forward on use, at most hourly', async () => {
    const store = createSessionStore(db);
    const { token, session } = await store.create({ accountId: TEST_ACCOUNT_ID });
    const soon = new Date(session.createdAt.getTime() + 10 * 60_000);
    expect((await store.resolve(token, soon))?.touched).toBe(false);

    const later = new Date(session.createdAt.getTime() + 2 * 60 * 60_000);
    const slid = await store.resolve(token, later);
    expect(slid?.touched).toBe(true);
    expect(slid?.session.expiresAt.getTime()).toBe(later.getTime() + SESSION_IDLE_TTL_MS);
  });

  it('expires after 30 days without use, and purges expired sessions', async () => {
    const store = createSessionStore(db);
    const { token, session } = await store.create({ accountId: TEST_ACCOUNT_ID });
    const after = new Date(session.createdAt.getTime() + SESSION_IDLE_TTL_MS + 1000);
    expect(await store.resolve(token, after)).toBeNull();
    expect(await store.purgeExpired(after)).toBe(1);
  });

  it('revokes one session, or all of one account’s sessions', async () => {
    const store = createSessionStore(db);
    const a = await store.create({ accountId: TEST_ACCOUNT_ID });
    const b = await store.create({ accountId: TEST_ACCOUNT_ID });
    const [inv] = (
      await db.execute<{ id: string }>(
        sql`insert into invites (label, code_hash) values ('t', 'h') returning id`,
      )
    ).rows;
    const v = await store.create({ inviteId: inv!.id, libraryId: TEST_LIBRARY_ID });
    await store.revoke(a.token);
    expect(await store.resolve(a.token)).toBeNull();
    const withToken = await store.create({
      accountId: TEST_ACCOUNT_ID,
      idToken: 'header.body.sig',
    });
    expect(await store.revoke(withToken.token)).toBe('header.body.sig');
    await store.revokeAllForAccount(TEST_ACCOUNT_ID);
    expect(await store.resolve(b.token)).toBeNull();
    expect(await store.resolve(v.token)).not.toBeNull();
  });

  it('refuses a session that is neither an account’s nor an invite’s', async () => {
    await expect(
      db.execute(
        sql`insert into sessions (token_hash, kind, expires_at) values ('x', 'account', now())`,
      ),
    ).rejects.toThrow();
  });
});
