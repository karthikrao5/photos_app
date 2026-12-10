import { type NextRequest, NextResponse } from 'next/server';

/**
 * Optimistic gate for account pages: no session cookie means straight to sign-in. It only checks
 * that the cookie exists; pages verify the session with the API (lib/auth.ts). Share pages
 * (/s/...) never need an account (ADR-0009, D9.5).
 */
export function proxy(req: NextRequest) {
  if (req.cookies.has('photos_session')) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = '/signin';
  url.search = `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Everything except sign-in, invite links (they send signed-out people to sign-up), share
  // pages, the API and static assets.
  matcher: ['/((?!signin|join/|s/|s$|api/|_next/|favicon\\.ico|robots\\.txt).*)'],
};
