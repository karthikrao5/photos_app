import createClient from 'openapi-fetch';
import type { components, paths } from './openapi.d.ts';

export type { components, paths };
export type Schemas = components['schemas'];

/**
 * Typed client generated from the API's OpenAPI spec (`pnpm gen:api`).
 * In the browser pass '' (same origin, routed by the reverse proxy); on the Next.js server
 * pass the API's internal URL.
 */
export function createApiClient(
  baseUrl: string,
  init?: { fetch?: typeof fetch; headers?: Record<string, string> },
) {
  return createClient<paths>({ baseUrl, ...init });
}

/** Turns an API error body into a message for the UI. */
export function errorMessage(error: unknown, fallback = 'Something went wrong.'): string {
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  return fallback;
}

export type ApiClient = ReturnType<typeof createApiClient>;
