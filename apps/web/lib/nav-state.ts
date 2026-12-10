/**
 * Whether the library sidebar is collapsed on wide screens, in a cookie so the server renders
 * it without a flash. A plain module: server components can't import values from client ones.
 */
export const NAV_COOKIE = 'photos.nav';
export type NavState = 'open' | 'closed';
