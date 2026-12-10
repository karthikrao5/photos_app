import {
  ChangeRoleRequest,
  CreatedLibraryInvite,
  CreateLibraryInviteRequest,
  ErrorResponse,
  LibraryInvitesResponse,
  MembersResponse,
  OkResponse,
  RedeemLibraryInviteRequest,
  RedeemLibraryInviteResponse,
} from '@photos/shared';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MemberError, type MembersService, RedeemError } from '../library/members.ts';

export interface MembersDeps {
  members: MembersService;
  redeem: (accountId: string, code: string) => Promise<{ libraryId: string; joined: boolean }>;
  /** The app's address, for invite links. */
  publicUrl: string;
  /** Per IP and per account (D13.2); 10 a minute by default. */
  redeemRateLimit?: { max: number; timeWindow: string | number };
}

function sendMemberError(reply: FastifyReply, err: unknown) {
  if (err instanceof MemberError) {
    const status = err.code === 'last_admin' ? 409 : 404;
    return reply.code(status).send({ error: err.code, message: err.message });
  }
  throw err;
}

/** Members, roles and library invites of one library (ADR-0013); under the library prefix. */
export const memberRoutes: FastifyPluginAsyncZod<MembersDeps> = async (
  app,
  { members, publicUrl },
) => {
  app.get(
    '/members',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['members'],
        summary: 'Members of this library and their roles',
        response: { 200: MembersResponse },
      },
    },
    async (req) => ({ members: await members.list(req.account!.id) }),
  );

  app.patch(
    '/members/:accountId',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['members'],
        summary: 'Change a member’s role; a library always keeps an admin (D13.1)',
        params: z.object({ accountId: z.uuid() }),
        body: ChangeRoleRequest,
        response: { 200: OkResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        await members.setRole(req.params.accountId, req.body.role);
        return { ok: true as const };
      } catch (err) {
        return sendMemberError(reply, err);
      }
    },
  );

  app.delete(
    '/members/:accountId',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['members'],
        summary: 'Remove a member: their access ends on their next request',
        params: z.object({ accountId: z.uuid() }),
        response: { 200: OkResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        await members.remove(req.params.accountId);
        return { ok: true as const };
      } catch (err) {
        return sendMemberError(reply, err);
      }
    },
  );

  app.post(
    '/leave',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['members'],
        summary: 'Leave this library (D13.3); the last admin can’t',
        response: { 200: OkResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        await members.remove(req.account!.id);
        return { ok: true as const };
      } catch (err) {
        return sendMemberError(reply, err);
      }
    },
  );

  app.get(
    '/members/invites',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['members'],
        summary: 'Library invites, newest first, with who joined',
        response: { 200: LibraryInvitesResponse },
      },
    },
    async () => ({ invites: await members.listInvites() }),
  );

  app.post(
    '/members/invites',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['members'],
        summary: 'Create a library invite; its code and link are shown only now (D13.2)',
        body: CreateLibraryInviteRequest,
        response: { 201: CreatedLibraryInvite },
      },
    },
    async (req, reply) => {
      const { invite, code } = await members.createInvite(
        {
          role: req.body.role,
          expiresInDays: req.body.expiresInDays,
          maxUses: req.body.maxUses,
        },
        req.account!.id,
      );
      return reply.code(201).send({ invite, code, link: `${publicUrl}/join/${code}` });
    },
  );

  app.delete(
    '/members/invites/:id',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['members'],
        summary: 'Revoke an invite: no new joins; members who joined stay',
        params: z.object({ id: z.uuid() }),
        response: { 200: OkResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        await members.revokeInvite(req.params.id);
        return { ok: true as const };
      } catch (err) {
        return sendMemberError(reply, err);
      }
    },
  );
};

/** Joining a library with an invite code (D13.2, D10.2); for any signed-in account. */
export const redeemRoutes: FastifyPluginAsyncZod<
  Pick<MembersDeps, 'redeem' | 'redeemRateLimit'>
> = async (app, { redeem, redeemRateLimit }) => {
  const limit = redeemRateLimit ?? { max: 10, timeWindow: '1 minute' };
  app.post(
    '/library-invites/redeem',
    {
      config: {
        access: 'account',
        // Per IP here, and per account in the preHandler.
        rateLimit: { ...limit, keyGenerator: (req) => `redeem:${req.ip}` },
      },
      schema: {
        tags: ['members'],
        summary: 'Join a library with an invite code; already a member changes nothing',
        body: RedeemLibraryInviteRequest,
        response: { 200: RedeemLibraryInviteResponse, 400: ErrorResponse, 403: ErrorResponse },
      },
      preHandler: perAccountLimit(limit),
    },
    async (req, reply) => {
      try {
        return await redeem(req.account!.id, req.body.code);
      } catch (err) {
        if (err instanceof RedeemError) {
          const status = err.reason === 'not_found' ? 400 : 403;
          return reply.code(status).send({ error: err.reason, message: err.message });
        }
        throw err;
      }
    },
  );
};

/** A fixed-window counter per account, alongside the per-IP rate limit. */
function perAccountLimit(limit: { max: number; timeWindow: string | number }) {
  const windowMs = typeof limit.timeWindow === 'number' ? limit.timeWindow : 60_000;
  const counts = new Map<string, { n: number; until: number }>();
  return async (req: { account?: { id: string } | null }, reply: FastifyReply) => {
    const id = req.account?.id;
    if (!id) return;
    const now = Date.now();
    const c = counts.get(id);
    if (!c || c.until <= now) {
      counts.set(id, { n: 1, until: now + windowMs });
      if (counts.size > 10_000) {
        for (const [k, v] of counts) if (v.until <= now) counts.delete(k);
      }
      return;
    }
    if (++c.n > limit.max) {
      return reply
        .code(429)
        .send({ error: 'rate_limited', message: 'Too many tries. Wait a minute and try again.' });
    }
  };
}
