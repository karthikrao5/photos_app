import { createApiClient } from '@photos/api-client';

/** Browser-side client: relative /api URLs, routed by the reverse proxy (or next dev rewrites). */
export const api = createApiClient('');

export const thumbUrl = (hash: string) => `/api/media/h/${hash}/thumb`;
export const previewUrl = (hash: string) => `/api/media/h/${hash}/preview`;
export const originalUrl = (id: string) => `/api/media/items/${id}/original`;
