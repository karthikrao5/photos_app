/** URLs inside one library (plan M1): pages under /l/<id>, its API under /api/libraries/<id>. */
export function libraryUrls(libraryId: string) {
  const api = `/api/libraries/${libraryId}`;
  return {
    id: libraryId,
    /** An app page in this library: href('/inbox') → /l/<id>/inbox. */
    href: (path: string) => `/l/${libraryId}${path === '/' ? '' : path}`,
    api: (path: string) => `${api}${path}`,
    thumb: (hash: string) => `${api}/media/h/${hash}/thumb`,
    preview: (hash: string) => `${api}/media/h/${hash}/preview`,
    original: (itemId: string) => `${api}/media/items/${itemId}/original`,
  };
}

export type LibraryUrls = ReturnType<typeof libraryUrls>;

/** The library id in an app path (/l/<id>/...), if any. */
export function libraryIdFromPath(pathname: string): string | undefined {
  return /^\/l\/([^/]+)/.exec(pathname)?.[1];
}
