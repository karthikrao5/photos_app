import type { ViewerAlbumResponse } from '@photos/shared';

/**
 * The share viewer's only way to talk to the server: the public share API (ADR-0009 D9.5).
 * Deliberately separate from the owner's API client.
 */
const BASE = '/api/public/s';

async function call<T>(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; data: T | null; error?: string; message?: string }> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  return res.ok
    ? { status: res.status, data: body as T }
    : { status: res.status, data: null, error: body?.error, message: body?.message };
}

export interface ViewerAlbumSummary {
  id: string;
  title: string;
  description: string | null;
  count: number;
  coverHash: string | null;
}

export const viewerApi = {
  redeem: (code: string) =>
    call<{ ok: true }>('/redeem', { method: 'POST', body: JSON.stringify({ code }) }),
  logout: () => call<{ ok: true }>('/logout', { method: 'POST', body: '{}' }),
  albums: () => call<{ albums: ViewerAlbumSummary[] }>('/albums'),
  album: (id: string) => call<ViewerAlbumResponse>(`/albums/${id}`),
};

export const viewerThumb = (hash: string) => `${BASE}/media/${hash}/thumb`;
export const viewerPreview = (hash: string) => `${BASE}/media/${hash}/preview`;
