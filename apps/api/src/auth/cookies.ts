import type { FastifyReply, FastifyRequest } from 'fastify';

/** The signed-in account's session (ADR-0011, D11.3). */
export const SESSION_COOKIE = 'photos_session';

/**
 * The cookie only carries the token; the server enforces the 30-day idle expiry. It is given the
 * longest lifetime browsers allow so that sliding the session forward never needs a new cookie
 * (pages are server-rendered, and a Set-Cookie on a server-to-server call never reaches the browser).
 */
const COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

/** Share viewers (ADR-0009 D9.5): a separate cookie that account routes never read. */
export const VIEWER_SESSION_COOKIE = 'photos_viewer';

/** A sign-in in progress: state, nonce and PKCE verifier, signed, for 10 minutes. */
export const SIGNIN_FLOW_COOKIE = 'photos_signin';
export const SIGNIN_FLOW_MAX_AGE_S = 10 * 60;

/** Behind the reverse proxy, req.protocol reflects X-Forwarded-Proto (trustProxy). */
const secure = (req: FastifyRequest) => req.protocol === 'https';

export function setSessionCookie(
  req: FastifyRequest,
  reply: FastifyReply,
  token: string,
  name = SESSION_COOKIE,
): void {
  reply.setCookie(name, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: secure(req),
    maxAge: COOKIE_MAX_AGE_S,
  });
}

export function clearSessionCookie(reply: FastifyReply, name = SESSION_COOKIE): void {
  reply.clearCookie(name, { path: '/' });
}

/** Only the auth routes read it; Lax so it comes back on the provider's redirect. */
export function setFlowCookie(req: FastifyRequest, reply: FastifyReply, value: string): void {
  reply.setCookie(SIGNIN_FLOW_COOKIE, value, {
    path: '/api/auth',
    httpOnly: true,
    sameSite: 'lax',
    secure: secure(req),
    signed: true,
    maxAge: SIGNIN_FLOW_MAX_AGE_S,
  });
}

export function clearFlowCookie(reply: FastifyReply): void {
  reply.clearCookie(SIGNIN_FLOW_COOKIE, { path: '/api/auth' });
}
