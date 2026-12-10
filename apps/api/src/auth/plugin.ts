import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { ErrorResponse, MeResponse, type MemberRole, SignOutResponse } from '@photos/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RouteAccess } from './access.ts';
import type { AccountStore } from './accounts.ts';
import {
  clearFlowCookie,
  clearSessionCookie,
  SESSION_COOKIE,
  setFlowCookie,
  setSessionCookie,
  SIGNIN_FLOW_COOKIE,
  VIEWER_SESSION_COOKIE,
} from './cookies.ts';
import type { Oidc, SignInFlow } from './oidc.ts';
import type { Session, SessionStore } from './sessions.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
  }
  interface FastifyRequest {
    /** The account session, on any route that sent a valid one. */
    session: Session | null;
    /** The viewer session on 'viewer-code' routes (its inviteId is always set). */
    viewer: Session | null;
    /** The signed-in account, once checked, on account and library routes. */
    account: { id: string } | null;
    /** The account's role in the route's library, on library routes. */
    role: MemberRole | null;
  }
}

export interface AuthOptions {
  sessions: SessionStore;
  accounts: Pick<AccountStore, 'signIn' | 'active' | 'me'>;
  oidc: Oidc;
  /** Signs the sign-in flow cookie. */
  cookieSecret: string;
  /** The address browsers use, e.g. https://photos.example.com: the callback is under it. */
  publicUrl: string;
  /** Runs `fn` in the account's database scope (src/db/scope.ts withAccount). */
  inAccount: <T>(accountId: string, fn: () => Promise<T>) => Promise<T>;
  /** Attempts per client IP per window on the sign-in routes (D11.3). */
  rateLimit?: { max: number; timeWindow: string | number };
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LIBRARY_PREFIX = '/api/libraries/:libraryId';

/**
 * Only same-site paths, so `next` can't be used as an open redirect. Browsers drop tabs and
 * newlines and read `\` as `/`, so `/\t/evil.com` would leave the site: resolve the path the way
 * a browser does and keep it only if it stays on the same origin.
 */
export function safeNext(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/') || /[\x00-\x1f\x7f\\]/.test(next)) {
    return '/';
  }
  const base = 'http://same.invalid';
  try {
    const u = new URL(next, base);
    return u.origin === base ? `${u.pathname}${u.search}${u.hash}` : '/';
  } catch {
    return '/';
  }
}

export const unauthenticated = { error: 'unauthenticated', message: 'Sign in required.' };
export const accountDisabled = {
  error: 'account_disabled',
  message: 'This account is disabled.',
};

/** A disabled (or deleted) account: end this session and say so (D11.2, D11.3). */
export async function refuseAccount(
  sessions: SessionStore,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await sessions.revoke(token);
  clearSessionCookie(reply);
  return reply.code(401).send(accountDisabled);
}

/**
 * Registers cookies, rate limiting, the access guard and the sign-in routes on the root
 * instance (not encapsulated: the guard must see every route, including plugins' routes).
 * Account state and library roles are checked on every request, inside the request's database
 * scope, so disabling an account or removing a member takes effect at once (D11.3).
 */
export async function registerAuth(root: FastifyInstance, opts: AuthOptions): Promise<void> {
  await root.register(cookie, { secret: opts.cookieSecret });
  await root.register(rateLimit, { global: false });
  const rateLimitOpts = opts.rateLimit ?? { max: 20, timeWindow: '1 minute' };

  // Cookie-authenticated JSON API: refuse text/plain bodies, which browsers can send
  // cross-site without a preflight.
  root.removeContentTypeParser('text/plain');

  root.decorateRequest('session', null);
  root.decorateRequest('viewer', null);
  root.decorateRequest('account', null);
  root.decorateRequest('role', null);

  // Account routes run in the account's scope, after checking the account is still enabled.
  // Library routes are scoped and checked by scopeToLibrary (src/routes/scoping.ts).
  root.addHook('onRoute', (route) => {
    if (route.url.startsWith(LIBRARY_PREFIX)) return;
    if ((route.config?.access ?? 'account') !== 'account') return;
    const handler = route.handler;
    route.handler = async function (req, reply) {
      const accountId = req.session!.accountId!;
      return opts.inAccount(accountId, async () => {
        if (!(await opts.accounts.active(accountId))) {
          return refuseAccount(opts.sessions, req, reply);
        }
        req.account = { id: accountId };
        return handler.call(this, req, reply);
      });
    };
  });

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

    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      const resolved = await opts.sessions.resolve(token);
      if (resolved?.session.kind === 'account') req.session = resolved.session;
      else clearSessionCookie(reply);
    }

    // Unmatched routes fall through to the 404 handler.
    if (!req.routeOptions.url) return;
    const access = req.routeOptions.config.access ?? 'account';
    if (access === 'public' || access === 'device') return;
    if (access === 'viewer-code') {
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
    // 'account' and 'library:*'
    if (!req.session) return reply.code(401).send(unauthenticated);
  });

  const signOutTarget = async (req: FastifyRequest, idToken: string | null) => {
    try {
      return await opts.oidc.logoutUrl(idToken);
    } catch (err) {
      req.log.warn({ err: (err as Error).message }, 'provider logout URL unavailable');
      return `${opts.publicUrl}/`;
    }
  };

  await root.register(
    async (app) => {
      const api = app.withTypeProvider<ZodTypeProvider>();

      api.get(
        '/start',
        {
          config: { access: 'public', rateLimit: rateLimitOpts },
          schema: {
            tags: ['auth'],
            summary: 'Sign in or create an account at the identity provider (ADR-0011, D11.1)',
            querystring: z.object({
              intent: z.enum(['signin', 'signup']).default('signin'),
              next: z.string().max(2048).optional(),
            }),
          },
        },
        async (req, reply) => {
          const { url, flow } = await opts.oidc.begin(req.query.intent, safeNext(req.query.next));
          setFlowCookie(req, reply, Buffer.from(JSON.stringify(flow)).toString('base64url'));
          return reply.redirect(url, 302);
        },
      );

      api.get(
        '/callback',
        {
          config: { access: 'public', rateLimit: rateLimitOpts },
          schema: {
            tags: ['auth'],
            summary: 'Where the identity provider sends the browser back',
            querystring: z.looseObject({}),
          },
        },
        async (req, reply) => {
          const flow = readFlow(req);
          clearFlowCookie(reply);
          if (!flow) return reply.redirect('/signin?error=expired', 302);
          const back = (error: string) =>
            reply.redirect(`/signin?error=${error}&next=${encodeURIComponent(flow.next)}`, 302);

          const outcome = await opts.oidc.complete(new URL(req.url, opts.publicUrl), flow);
          if (!outcome.ok) {
            if (outcome.reason === 'failed') {
              req.log.warn({ detail: outcome.detail }, 'sign-in callback refused');
            }
            return back(outcome.reason);
          }
          const result = await opts.accounts.signIn(outcome.identity);
          if ('disabled' in result) return back('disabled');
          if (result.created) req.log.info({ accountId: result.accountId }, 'account created');
          const { token } = await opts.sessions.create(
            { accountId: result.accountId, idToken: outcome.idToken },
            req.headers['user-agent'],
          );
          setSessionCookie(req, reply, token);
          return reply.redirect(flow.next, 302);
        },
      );

      api.post(
        '/logout',
        {
          config: { access: 'public' },
          schema: {
            tags: ['auth'],
            summary: 'Sign out this device',
            response: { 200: SignOutResponse },
          },
        },
        async (req, reply) => {
          const token = req.cookies[SESSION_COOKIE];
          const idToken = token ? await opts.sessions.revoke(token) : null;
          clearSessionCookie(reply);
          return { ok: true as const, redirectTo: await signOutTarget(req, idToken) };
        },
      );

      api.post(
        '/logout-all',
        {
          schema: {
            tags: ['auth'],
            summary: 'Sign out all devices (D11.3)',
            response: { 200: SignOutResponse, 401: ErrorResponse },
          },
        },
        async (req, reply) => {
          const idToken = req.session?.idToken ?? null;
          await opts.sessions.revokeAllForAccount(req.account!.id);
          clearSessionCookie(reply);
          return { ok: true as const, redirectTo: await signOutTarget(req, idToken) };
        },
      );
    },
    { prefix: '/api/auth' },
  );

  root.withTypeProvider<ZodTypeProvider>().get(
    '/api/me',
    {
      schema: {
        tags: ['auth'],
        summary: 'The signed-in account, its libraries and pending library requests',
        response: { 200: MeResponse, 401: ErrorResponse },
      },
    },
    async (req) => opts.accounts.me(req.account!.id),
  );
}

function readFlow(req: FastifyRequest): SignInFlow | null {
  const raw = req.cookies[SIGNIN_FLOW_COOKIE];
  if (!raw) return null;
  const unsigned = req.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return null;
  try {
    const flow = JSON.parse(Buffer.from(unsigned.value, 'base64url').toString()) as SignInFlow;
    if (!flow.state || !flow.nonce || !flow.verifier) return null;
    return { ...flow, next: safeNext(flow.next) };
  } catch {
    return null;
  }
}
