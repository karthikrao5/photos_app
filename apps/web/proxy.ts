import { type NextRequest, NextResponse } from 'next/server';

/**
 * Optimistic gate for owner pages: no session cookie means straight to sign-in. It only checks
 * that the cookie exists; owner pages verify the session with the API (lib/auth.ts).
 * Share pages (/s/...) are never gated by the owner's sign-in (ADR-0009, D9.5).
 */
export function proxy(req: NextRequest) {
  if (req.cookies.has('photos_session')) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  url.search = `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Everything except sign-in, first-run setup, share pages, the API and static assets.
  matcher: ['/((?!login|setup|s/|s$|api/|_next/|favicon\\.ico|robots\\.txt).*)'],
};
