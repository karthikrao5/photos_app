import { createApiClient } from '@photos/api-client';
import { libraryIdFromPath } from './library';

/**
 * Browser-side client: relative /api URLs, routed by the reverse proxy (or next dev rewrites).
 * Library routes go to the library in the page's URL (/l/<id>/...); media URLs come from
 * useLibrary().
 */
export const api = createApiClient('', {
  libraryId: () =>
    typeof window === 'undefined' ? undefined : libraryIdFromPath(window.location.pathname),
});
