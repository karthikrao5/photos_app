import createClient from 'openapi-fetch';
import type { components, paths } from './openapi.d.ts';

export type { components, paths };
export type Schemas = components['schemas'];

/**
 * Typed client generated from the API's OpenAPI spec (`pnpm gen:api`).
 * In the browser pass '' (same origin, routed by the reverse proxy); on the Next.js server
 * pass the API's internal URL.
 */
export function createApiClient(baseUrl: string, init?: { fetch?: typeof fetch }) {
  return createClient<paths>({ baseUrl, ...init });
}

export type ApiClient = ReturnType<typeof createApiClient>;
