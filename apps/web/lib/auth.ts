import 'server-only';
import type { MeResponse } from '@photos/shared';
import { redirect } from 'next/navigation';
import { serverApi } from './api';

/**
 * The signed-in account and its libraries, or a redirect to sign-in. The API is the authority
 * (ADR-0011): pages only use this to decide what to show.
 */
export async function requireAccount(returnTo = '/'): Promise<MeResponse> {
  const { data, response } = await (await serverApi()).GET('/api/me', { cache: 'no-store' });
  if (response.status === 401 || !data) {
    redirect(`/signin?next=${encodeURIComponent(returnTo)}`);
  }
  return data;
}

/** The signed-in account, or null; for pages anyone can open. */
export async function currentAccount(): Promise<MeResponse | null> {
  const { data } = await (await serverApi()).GET('/api/me', { cache: 'no-store' });
  return data ?? null;
}

/** The library `/` opens: the last one used, else the first; null means none yet. */
export function homeLibrary(me: MeResponse): string | null {
  const last = me.lastLibraryId && me.libraries.find((l) => l.id === me.lastLibraryId);
  return last ? last.id : (me.libraries[0]?.id ?? null);
}

/** Only same-site relative paths, so ?next= can't be used as an open redirect. */
export function safeReturnTo(next: string | string[] | undefined): string {
  const v = Array.isArray(next) ? next[0] : next;
  // Browsers drop tabs and newlines and read `\` as `/` (`/\t/evil.com` leaves the site), so
  // refuse those, then keep the path only if it resolves to the same origin.
  if (!v || !v.startsWith('/') || /[\x00-\x1f\x7f\\]/.test(v)) return '/';
  const base = 'http://same.invalid';
  try {
    const u = new URL(v, base);
    return u.origin === base ? `${u.pathname}${u.search}${u.hash}` : '/';
  } catch {
    return '/';
  }
}
