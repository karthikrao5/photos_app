import type { MemberRole } from '@photos/shared';

/**
 * Who may call a route (plan, "Roles and route access"):
 * - `public`: anyone.
 * - `account`: a signed-in, enabled account; no library needed.
 * - `library:<role>`: a member of the route's library with at least that role (ADR-0013,
 *   D13.1). Under /api/libraries/:libraryId a route without an access value is
 *   `library:admin`, and elsewhere `account`, so a forgotten value fails safe.
 * - `viewer-code`: a share-code viewer (ADR-0009 D9.3–D9.5), only under /api/public/s.
 * - `device`: a backup app with a device password (ADR-0011, D11.4), only under /dav; the
 *   WebDAV routes check it themselves on every request (src/dav/webdav.ts).
 */
export type RouteAccess =
  | 'public'
  | 'account'
  | 'library:viewer'
  | 'library:editor'
  | 'library:admin'
  | 'viewer-code'
  | 'device';

const RANK: Record<MemberRole, number> = { viewer: 0, editor: 1, admin: 2 };

export const roleAtLeast = (role: MemberRole, needed: MemberRole) => RANK[role] >= RANK[needed];

export function requiredRole(access: RouteAccess): MemberRole | null {
  return access.startsWith('library:') ? (access.slice('library:'.length) as MemberRole) : null;
}
