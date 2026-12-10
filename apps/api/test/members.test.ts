import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemberError, RedeemError } from '../src/library/members.ts';
import { buildTestApp, libUrl, TEST_PUBLIC_URL } from './helpers.ts';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('library invites and members over HTTP (ADR-0013)', () => {
  it('redeem: signed in only, a reason for each refusal, rate-limited per account', async () => {
    const reasons: Record<string, RedeemError> = {
      'EXPI-RED0-0000': new RedeemError('expired', 'That invite has expired.'),
      'PEND-ING0-0000': new RedeemError('library_pending', 'Not open yet.'),
      'NOPE-NOPE-NOPE': new RedeemError('not_found', 'Not valid.'),
    };
    const built = await buildTestApp({
      members: {
        members: {} as never,
        publicUrl: TEST_PUBLIC_URL,
        redeemRateLimit: { max: 5, timeWindow: 60_000 },
        redeem: async (_account, code) => {
          if (reasons[code]) throw reasons[code];
          return { libraryId: '11111111-1111-4111-8111-111111111111', joined: true };
        },
      },
    });
    app = built.app;
    const post = (code: string, cookie?: string) =>
      app!.inject({
        method: 'POST',
        url: '/api/library-invites/redeem',
        headers: cookie ? { cookie } : {},
        payload: { code },
      });
    const anon = await post('GOOD-CODE-0000');
    expect(anon.statusCode, anon.body).toBe(401);
    const { cookie } = await built.signInAs(null);
    expect((await post('GOOD-CODE-0000', cookie)).json()).toEqual({
      libraryId: '11111111-1111-4111-8111-111111111111',
      joined: true,
    });
    const expired = await post('EXPI-RED0-0000', cookie);
    expect([expired.statusCode, expired.json().error]).toEqual([403, 'expired']);
    expect((await post('PEND-ING0-0000', cookie)).json().error).toBe('library_pending');
    expect((await post('NOPE-NOPE-NOPE', cookie)).statusCode).toBe(400);
    expect((await post('NOPE-NOPE-NOPE', cookie)).statusCode).toBe(400);
    // The sixth try in a minute (limit 5).
    expect((await post('NOPE-NOPE-NOPE', cookie)).statusCode).toBe(429);
  });

  it('admins create invites with a /join link; the last admin rule answers 409', async () => {
    const created: unknown[] = [];
    const built = await buildTestApp({
      members: {
        publicUrl: TEST_PUBLIC_URL,
        redeem: async () => {
          throw new Error('unused');
        },
        members: {
          createInvite: async (req: unknown) => {
            created.push(req);
            return {
              code: 'ABCD-EFGH-JKMN',
              invite: {
                id: '22222222-2222-4222-8222-222222222222',
                role: 'viewer',
                status: 'active',
                expiresAt: new Date().toISOString(),
                maxUses: 1,
                uses: 0,
                createdAt: new Date().toISOString(),
                createdBy: 'alice',
                joined: [],
              },
            };
          },
          setRole: async () => {
            throw new MemberError('last_admin', 'A library always keeps at least one admin.');
          },
        } as never,
      },
    });
    app = built.app;
    const { cookie } = await built.signInAs('admin');
    const res = await app.inject({
      method: 'POST',
      url: libUrl('/api/members/invites'),
      headers: { cookie },
      payload: { role: 'viewer' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().link).toBe(`${TEST_PUBLIC_URL}/join/ABCD-EFGH-JKMN`);
    expect(created).toEqual([{ role: 'viewer', expiresInDays: 7, maxUses: 1 }]);

    const demote = await app.inject({
      method: 'PATCH',
      url: libUrl('/api/members/33333333-3333-4333-8333-333333333333'),
      headers: { cookie },
      payload: { role: 'viewer' },
    });
    expect([demote.statusCode, demote.json().error]).toEqual([409, 'last_admin']);
  });

  it('editors and viewers can’t manage members, but anyone can leave', async () => {
    const built = await buildTestApp({
      members: {
        publicUrl: TEST_PUBLIC_URL,
        redeem: async () => {
          throw new Error('unused');
        },
        members: { remove: async () => {} } as never,
      },
    });
    app = built.app;
    const { cookie } = await built.signInAs('editor');
    const list = await app.inject({ url: libUrl('/api/members'), headers: { cookie } });
    expect(list.statusCode).toBe(403);
    const leave = await app.inject({
      method: 'POST',
      url: libUrl('/api/leave'),
      headers: { cookie },
    });
    expect(leave.json()).toEqual({ ok: true });
  });
});
