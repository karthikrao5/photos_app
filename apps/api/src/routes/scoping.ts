import type { RouteOptions } from 'fastify';
import { z, type ZodObject } from 'zod';
import { requiredRole, roleAtLeast, type RouteAccess } from '../auth/access.ts';
import { clearSessionCookie, VIEWER_SESSION_COOKIE } from '../auth/cookies.ts';
import { refuseAccount } from '../auth/plugin.ts';
import type { SessionStore } from '../auth/sessions.ts';
import type { LibrariesService } from '../library/libraries.ts';
import type { InviteService } from '../sharing/invites.ts';

const notFound = { error: 'not_found', message: 'Not found.' };

/** Runs `fn` in a library's scope (src/db/scope.ts withLibrary, bound to the app's pool). */
export type InLibrary = <T>(
  libraryId: string,
  accountId: string | null,
  fn: () => Promise<T>,
) => Promise<T>;

const forbidden = (needed: string) => ({
  error: 'forbidden',
  message: `This needs the ${needed} role in this library.`,
});

/**
 * Library routes live under /api/libraries/:libraryId (plan M1). Each handler runs in that
 * library's scope (src/db/scope.ts) after checking, in the same scope, that the account is
 * enabled and is a member with the route's role (ADR-0013, D13.1). A missing library, a pending
 * one and one the caller doesn't belong to all answer 404, so nothing reveals that another
 * library exists (ADR-0010, D10.5). A route without an access value is admin-only.
 */
export function scopeToLibrary(
  route: RouteOptions,
  deps: {
    inLibrary: InLibrary;
    libraries: Pick<LibrariesService, 'access'>;
    sessions: SessionStore;
  },
): void {
  route.config = { ...route.config, access: route.config?.access ?? 'library:admin' };
  const needed = requiredRole(route.config.access as RouteAccess);
  if (!needed) throw new Error(`library route ${route.method} ${route.url} needs a library role`);
  const params = route.schema?.params as ZodObject | undefined;
  route.schema = {
    ...route.schema,
    // Routes without a params schema read their own params unchecked: keep them.
    params: params
      ? params.extend({ libraryId: z.uuid() })
      : z.looseObject({ libraryId: z.uuid() }),
  };
  const handler = route.handler;
  route.handler = async function (req, reply) {
    const { libraryId } = req.params as { libraryId: string };
    const accountId = req.session!.accountId!;
    return deps.inLibrary(libraryId, accountId, async () => {
      const { active, role } = await deps.libraries.access(libraryId, accountId);
      if (!active) return refuseAccount(deps.sessions, req, reply);
      if (!role) return reply.code(404).send(notFound);
      if (!roleAtLeast(role, needed)) return reply.code(403).send(forbidden(needed));
      req.account = { id: accountId };
      req.role = role;
      return handler.call(this, req, reply);
    });
  };
}

/**
 * Viewer routes (share codes, ADR-0009 D9.3–D9.5) run in their invite's library scope. The
 * invite is checked there on every request, so deleting or expiring it ends access at once.
 */
export function scopeToInvite(
  route: RouteOptions,
  deps: { inLibrary: InLibrary; invites: Pick<InviteService, 'isActive'> },
): void {
  if (route.config?.access !== 'viewer-code') return;
  const handler = route.handler;
  route.handler = async function (req, reply) {
    const viewer = req.viewer!;
    return deps.inLibrary(viewer.libraryId!, null, async () => {
      if (!(await deps.invites.isActive(viewer.inviteId!))) {
        clearSessionCookie(reply, VIEWER_SESSION_COOKIE);
        return reply.code(401).send({
          error: 'invite_ended',
          message: 'This invite has ended or expired. Ask for a new code.',
        });
      }
      return handler.call(this, req, reply);
    });
  };
}
