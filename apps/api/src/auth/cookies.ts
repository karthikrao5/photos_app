import type { FastifyReply, FastifyRequest } from 'fastify';

export const OWNER_SESSION_COOKIE = 'photos_session';

/**
 * The cookie only carries the token; the server enforces the 30-day idle expiry. It is given the
 * longest lifetime browsers allow so that sliding the session forward never needs a new cookie
 * (pages are server-rendered, and a Set-Cookie on a server-to-server call never reaches the browser).
 */
const COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

/** Share viewers (ADR-0009 D9.5): a separate cookie that owner routes never read. */
export const VIEWER_SESSION_COOKIE = 'photos_viewer';

export function setSessionCookie(
  req: FastifyRequest,
  reply: FastifyReply,
  token: string,
  name = OWNER_SESSION_COOKIE,
): void {
  reply.setCookie(name, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    // Behind the reverse proxy, req.protocol reflects X-Forwarded-Proto (trustProxy).
    secure: req.protocol === 'https',
    maxAge: COOKIE_MAX_AGE_S,
  });
}

export function clearSessionCookie(reply: FastifyReply, name = OWNER_SESSION_COOKIE): void {
  reply.clearCookie(name, { path: '/' });
}
