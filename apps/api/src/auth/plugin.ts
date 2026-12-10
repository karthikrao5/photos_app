import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { AuthConfigResponse, ErrorResponse, OkResponse, SessionResponse } from '@photos/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  clearSessionCookie,
  OWNER_SESSION_COOKIE,
  setSessionCookie,
  VIEWER_SESSION_COOKIE,
} from './cookies.ts';
import type { LoginMethodContext, OwnerLoginMethod } from './methods/types.ts';
import type { Session, SessionStore } from './sessions.ts';

/**
 * Who may call a route. Routes default to 'owner': forgetting to mark a new route fails safe.
 * 'viewer' is invite-code access (ADR-0009 D9.3–D9.5), used only under /api/public/s so the
 * proxy can expose it separately (ADR-0006, D6.2). Owner routes never accept a viewer session,
 * and viewer routes read only the viewer cookie, never the owner's (D9.5).
 */
export type RouteAccess = 'public' | 'owner' | 'viewer';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
  }
  interface FastifyRequest {
    session: Session | null;
    /** The viewer session on 'viewer' routes (its inviteId is always set). */
    viewer: Session | null;
  }
}

export interface AuthOptions {
  sessions: SessionStore;
  loginMethod: OwnerLoginMethod;
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Registers cookies, rate limiting, the access guard and the /api/auth routes on the root
 * instance (not encapsulated: the guard must see every route, including plugins' routes).
 */
export async function registerAuth(root: FastifyInstance, opts: AuthOptions): Promise<void> {
  await root.register(cookie);
  await root.register(rateLimit, { global: false });

  // Cookie-authenticated JSON API: refuse text/plain bodies, which browsers can send
  // cross-site without a preflight.
  root.removeContentTypeParser('text/plain');

  root.decorateRequest('session', null);
  root.decorateRequest('viewer', null);

  root.addHook('onRequest', async (req, reply) => {
    // CSRF defence in depth alongside SameSite=Lax: a browser always sends Origin on unsafe
    // cross-site requests, so reject any whose origin isn't this host.
    if (UNSAFE_METHODS.has(req.method) && req.headers.origin) {
      let originHost: string | null = null;
      try {
        originHost = new URL(req.headers.origin).host;
      } catch {}
      if (originHost !== req.host) {
        return reply
          .code(403)
          .send({ error: 'bad_origin', message: 'Cross-origin request refused.' });
      }
    }

    const token = req.cookies[OWNER_SESSION_COOKIE];
    if (token) {
      const resolved = await opts.sessions.resolve(token);
      if (resolved?.session.kind === 'owner') {
        req.session = resolved.session;
      } else {
        clearSessionCookie(reply);
      }
    }

    // Unmatched routes fall through to the 404 handler.
    if (!req.routeOptions.url) return;
    const access = req.routeOptions.config.access ?? 'owner';
    if (access === 'viewer') {
      const vt = req.cookies[VIEWER_SESSION_COOKIE];
      const resolved = vt ? await opts.sessions.resolve(vt) : null;
      if (
        resolved?.session.kind === 'viewer' &&
        resolved.session.inviteId &&
        resolved.session.libraryId
      ) {
        req.viewer = resolved.session;
        return;
      }
      if (!vt) {
        return reply.code(401).send({ error: 'no_invite', message: 'Enter your invite code.' });
      }
      clearSessionCookie(reply, VIEWER_SESSION_COOKIE);
      return reply.code(401).send({
        error: 'invite_ended',
        message: 'This invite has ended or expired. Ask for a new code.',
      });
    }
    if (access === 'owner' && !req.session) {
      return reply.code(401).send({ error: 'unauthenticated', message: 'Sign in required.' });
    }
  });

  const startOwnerSession = async (req: FastifyRequest, reply: FastifyReply) => {
    const { token, session } = await opts.sessions.create('owner', req.headers['user-agent']);
    req.session = session;
    setSessionCookie(req, reply, token);
  };

  const ctx: LoginMethodContext = {
    startOwnerSession,
    revokeAllOwnerSessions: () => opts.sessions.revokeAllOwner(),
  };

  await root.register(
    async (app) => {
      const api = app.withTypeProvider<ZodTypeProvider>();

      api.get(
        '/config',
        {
          config: { access: 'public' },
          schema: {
            tags: ['auth'],
            summary: 'How the owner signs in, and whether first-run setup is pending',
            response: { 200: AuthConfigResponse },
          },
        },
        async () => opts.loginMethod.describe(),
      );

      api.get(
        '/session',
        {
          schema: {
            tags: ['auth'],
            summary: 'The current owner session',
            response: { 200: SessionResponse, 401: ErrorResponse },
          },
        },
        async (req) => ({
          kind: 'owner' as const,
          createdAt: req.session!.createdAt.toISOString(),
          expiresAt: req.session!.expiresAt.toISOString(),
        }),
      );

      api.post(
        '/logout',
        {
          config: { access: 'public' },
          schema: {
            tags: ['auth'],
            summary: 'Sign out this device',
            response: { 200: OkResponse },
          },
        },
        async (req, reply) => {
          const token = req.cookies[OWNER_SESSION_COOKIE];
          if (token) await opts.sessions.revoke(token);
          clearSessionCookie(reply);
          return { ok: true as const };
        },
      );

      api.post(
        '/logout-all',
        {
          schema: {
            tags: ['auth'],
            summary: 'Sign out all devices',
            response: { 200: OkResponse },
          },
        },
        async (_req, reply) => {
          await opts.sessions.revokeAllOwner();
          clearSessionCookie(reply);
          return { ok: true as const };
        },
      );

      await api.register(opts.loginMethod.routes, { prefix: `/${opts.loginMethod.id}`, ...ctx });
    },
    { prefix: '/api/auth' },
  );
}
