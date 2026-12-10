import type { RouteOptions } from 'fastify';
import { z, type ZodObject } from 'zod';
import { clearSessionCookie, VIEWER_SESSION_COOKIE } from '../auth/cookies.ts';
import type { LibrariesService } from '../library/libraries.ts';
import type { InviteService } from '../sharing/invites.ts';

const notFound = { error: 'not_found', message: 'Not found.' };

/** Runs `fn` in a library's scope (src/db/scope.ts withLibrary, bound to the app's pool). */
export type InLibrary = <T>(libraryId: string, fn: () => Promise<T>) => Promise<T>;

/**
 * Library routes live under /api/libraries/:libraryId (plan M1). Each handler runs in that
 * library's scope (src/db/scope.ts), after checking the library exists and is open; a missing
 * library and one the caller can't use both answer 404, so nothing reveals that another
 * library exists (ADR-0010, D10.5).
 */
export function scopeToLibrary(
  route: RouteOptions,
  deps: { inLibrary: InLibrary; libraries: Pick<LibrariesService, 'isOpen'> },
): void {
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
    return deps.inLibrary(libraryId, async () => {
      if (!(await deps.libraries.isOpen(libraryId))) return reply.code(404).send(notFound);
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
  if (route.config?.access !== 'viewer') return;
  const handler = route.handler;
  route.handler = async function (req, reply) {
    const viewer = req.viewer!;
    return deps.inLibrary(viewer.libraryId!, async () => {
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
