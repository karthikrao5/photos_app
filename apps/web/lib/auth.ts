import 'server-only';
import { redirect } from 'next/navigation';
import { serverApi } from './api';

/** The owner session, or a redirect to sign-in. The API is the authority (ADR-0009). */
export async function requireOwner(returnTo = '/') {
  const { data, response } = await (
    await serverApi()
  ).GET('/api/auth/session', { cache: 'no-store' });
  if (response.status === 401 || !data) {
    redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  }
  return data;
}

export async function getAuthConfig() {
  const { data, error } = await (await serverApi()).GET('/api/auth/config', { cache: 'no-store' });
  if (error || !data) throw new Error('The API is not reachable.');
  return data;
}

export async function hasOwnerSession(): Promise<boolean> {
  const { response } = await (await serverApi()).GET('/api/auth/session', { cache: 'no-store' });
  return response.ok;
}

/** Only same-site relative paths, so ?next= can't be used as an open redirect. */
export function safeReturnTo(next: string | string[] | undefined): string {
  const v = Array.isArray(next) ? next[0] : next;
  return v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : '/';
}
