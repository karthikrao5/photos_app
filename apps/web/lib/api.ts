import 'server-only';
import { createApiClient } from '@photos/api-client';

/**
 * Server-side API client. Server components reach the API directly over the internal network
 * (API_INTERNAL_URL); browsers use relative /api URLs routed by the reverse proxy.
 */
export function serverApi() {
  return createApiClient(process.env.API_INTERNAL_URL ?? 'http://localhost:3001');
}
