import type { LoginMethod } from '@photos/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

/**
 * A way for the owner to prove who they are (ADR-0009, D9.1–D9.2): the built-in password
 * today, an OpenID Connect provider later. A method only establishes identity; once it has,
 * it calls `startOwnerSession` and everything after that (cookies, route protection, sign-out)
 * is shared and method-agnostic.
 *
 * Adding a method: implement this interface, mount its routes under /api/auth/<id>/, and add
 * a case to createLoginMethod(). No other route changes.
 */
export interface LoginMethodContext {
  startOwnerSession(req: FastifyRequest, reply: FastifyReply): Promise<void>;
  /** Signs out every owner device, e.g. after a credential change. */
  revokeAllOwnerSessions(): Promise<void>;
}

export interface OwnerLoginMethod {
  /** URL segment: routes are mounted under /api/auth/<id>/. */
  id: string;
  /** What the login page should render, and whether first-run setup is still pending. */
  describe(): Promise<{ method: LoginMethod; setupRequired: boolean; setupTokenRequired: boolean }>;
  routes: FastifyPluginAsyncZod<LoginMethodContext>;
}
