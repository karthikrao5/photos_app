import 'server-only';
import { createApiClient } from '@photos/api-client';
import { cookies } from 'next/headers';

/**
 * Server-side API client. Server components reach the API directly over the internal network
 * (API_INTERNAL_URL) and forward the browser's cookies, so the API sees the account's session.
 * Browsers use relative /api URLs routed by the reverse proxy. Pass the page's library for
 * library routes.
 */
export async function serverApi(libraryId?: string) {
  const cookie = (await cookies()).toString();
  return createApiClient(process.env.API_INTERNAL_URL ?? 'http://localhost:3001', {
    headers: cookie ? { cookie } : {},
    libraryId,
  });
}
