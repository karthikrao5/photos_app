import createClient from 'openapi-fetch';
import { LIBRARY_ROUTE_SEGMENTS } from './library-routes.ts';
import type { components, paths } from './openapi.d.ts';

export type { components, paths };
export type Schemas = components['schemas'];
export { LIBRARY_ROUTE_SEGMENTS };

/**
 * `/api/<library route>` → `/api/libraries/<libraryId>/<library route>` (plan M1). Other
 * paths are returned unchanged. Throws for a library route when no library is known.
 */
export function libraryPath(path: string, libraryId: string | undefined): string {
  const m = /^\/api\/([^/?#]+)(.*)$/.exec(path);
  if (!m || !LIBRARY_ROUTE_SEGMENTS.has(m[1]!)) return path;
  if (!libraryId) throw new Error(`${path} belongs to a library, but no library is open`);
  return `/api/libraries/${encodeURIComponent(libraryId)}/${m[1]}${m[2]}`;
}

/**
 * Typed client generated from the API's OpenAPI spec (`pnpm gen:api`).
 * In the browser pass '' (same origin, routed by the reverse proxy); on the Next.js server
 * pass the API's internal URL.
 *
 * Library routes are named without their library (`/api/timeline/index`); `libraryId` says
 * which library they go to, and may be a function read at request time.
 */
export function createApiClient(
  baseUrl: string,
  init?: {
    fetch?: typeof fetch;
    headers?: Record<string, string>;
    libraryId?: string | (() => string | undefined);
  },
) {
  const { libraryId, ...rest } = init ?? {};
  const client = createClient<paths>({ baseUrl, ...rest });
  client.use({
    async onRequest({ request }) {
      const url = new URL(request.url);
      const id = typeof libraryId === 'function' ? libraryId() : libraryId;
      const path = libraryPath(url.pathname, id);
      if (path === url.pathname) return undefined;
      url.pathname = path;
      // `new Request(url, request)` would copy the body as a stream, which browsers refuse
      // without `duplex`; the bodies here are small JSON, so read them out.
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
      return new Request(url, {
        method: request.method,
        headers: request.headers,
        body: hasBody ? await request.blob() : undefined,
        credentials: request.credentials,
        signal: request.signal,
        cache: request.cache,
        redirect: request.redirect,
      });
    },
  });
  return client;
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
