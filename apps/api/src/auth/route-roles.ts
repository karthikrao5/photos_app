import type { RouteAccess } from './access.ts';

/**
 * The access every route is expected to have (plan, "Roles and route access"; ADR-0013,
 * D13.1). Routes declare their own `config.access`; test/route-roles.test.ts compares what is
 * registered with this list and fails on any route that's missing or different, so a role
 * change is always a deliberate edit in two places.
 */
export const ROUTE_ROLES: Record<string, RouteAccess> = {
  // Installation-level
  'GET /api/health': 'public',
  'GET /api/ready': 'public',
  'GET /api/auth/start': 'public',
  'GET /api/auth/callback': 'public',
  'POST /api/auth/logout': 'public',
  'POST /api/auth/logout-all': 'account',
  'GET /api/me': 'account',
  'GET /api/libraries': 'account',
  'POST /api/libraries': 'account',
  'POST /api/library-invites/redeem': 'account',

  // One library (plan M1)
  'GET /api/libraries/:libraryId': 'library:viewer',
  'GET /api/libraries/:libraryId/status': 'library:viewer',
  'GET /api/libraries/:libraryId/timeline/index': 'library:viewer',
  'GET /api/libraries/:libraryId/timeline/days': 'library:viewer',
  'GET /api/libraries/:libraryId/timeline/undated': 'library:viewer',
  'GET /api/libraries/:libraryId/items/:id': 'library:viewer',
  'GET /api/libraries/:libraryId/lists/:view': 'library:viewer',
  'GET /api/libraries/:libraryId/counts': 'library:viewer',
  'GET /api/libraries/:libraryId/media/h/:hash/:kind': 'library:viewer',
  'GET /api/libraries/:libraryId/media/items/:id/original': 'library:viewer',
  'GET /api/libraries/:libraryId/edits/recent': 'library:viewer',
  'GET /api/libraries/:libraryId/items/:id/history': 'library:viewer',
  'GET /api/libraries/:libraryId/tags': 'library:viewer',
  'GET /api/libraries/:libraryId/people': 'library:viewer',
  'GET /api/libraries/:libraryId/search/suggest': 'library:viewer',
  'GET /api/libraries/:libraryId/settings': 'library:viewer',
  'GET /api/libraries/:libraryId/albums': 'library:viewer',
  'GET /api/libraries/:libraryId/albums/:id': 'library:viewer',
  'GET /api/libraries/:libraryId/folders': 'library:viewer',
  'GET /api/libraries/:libraryId/uploads': 'library:editor',
  'POST /api/libraries/:libraryId/uploads/retry': 'library:admin',
  'GET /api/libraries/:libraryId/missing': 'library:viewer',
  'GET /api/libraries/:libraryId/duplicates': 'library:viewer',
  'GET /api/libraries/:libraryId/duplicates/export': 'library:viewer',
  'GET /api/libraries/:libraryId/scans/current': 'library:viewer',
  'GET /api/libraries/:libraryId/library/stats': 'library:viewer',

  'PATCH /api/libraries/:libraryId/items/:id': 'library:editor',
  'POST /api/libraries/:libraryId/edits': 'library:editor',
  'POST /api/libraries/:libraryId/edits/:id/undo': 'library:editor',
  'POST /api/libraries/:libraryId/trash/empty': 'library:editor',
  'POST /api/libraries/:libraryId/albums': 'library:editor',
  'PATCH /api/libraries/:libraryId/albums/:id': 'library:editor',
  'DELETE /api/libraries/:libraryId/albums/:id': 'library:editor',
  'POST /api/libraries/:libraryId/missing/forget': 'library:editor',
  'GET /api/libraries/:libraryId/members': 'library:admin',
  'PATCH /api/libraries/:libraryId/members/:accountId': 'library:admin',
  'DELETE /api/libraries/:libraryId/members/:accountId': 'library:admin',
  'POST /api/libraries/:libraryId/leave': 'library:viewer',
  'GET /api/libraries/:libraryId/members/invites': 'library:admin',
  'POST /api/libraries/:libraryId/members/invites': 'library:admin',
  'DELETE /api/libraries/:libraryId/members/invites/:id': 'library:admin',
  'GET /api/libraries/:libraryId/invites': 'library:editor',
  'POST /api/libraries/:libraryId/invites': 'library:editor',
  'PATCH /api/libraries/:libraryId/invites/:id': 'library:editor',
  'DELETE /api/libraries/:libraryId/invites/:id': 'library:editor',

  'POST /api/libraries/:libraryId/scans': 'library:admin',
  'POST /api/libraries/:libraryId/scans/:id/pause': 'library:admin',
  'POST /api/libraries/:libraryId/scans/:id/resume': 'library:admin',
  'POST /api/libraries/:libraryId/scans/:id/cancel': 'library:admin',
  'POST /api/libraries/:libraryId/library/thumbnails/rebuild': 'library:admin',
  'PATCH /api/libraries/:libraryId/settings': 'library:admin',

  // Share-code viewers (ADR-0009 D9.3–D9.5), only when sharing is on
  'GET /api/public/s/status': 'public',
  'POST /api/public/s/redeem': 'public',
  'POST /api/public/s/logout': 'public',
  'GET /api/public/s/albums': 'viewer-code',
  'GET /api/public/s/albums/:id': 'viewer-code',
  'GET /api/public/s/media/:hash/:kind': 'viewer-code',

  // API documentation (every route under /api/docs)
  'GET /api/docs*': 'account',
};
