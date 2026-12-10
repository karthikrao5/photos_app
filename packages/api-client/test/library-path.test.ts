import { describe, expect, it } from 'vitest';
import { createApiClient, libraryPath } from '../src/index.ts';

const LIB = '11111111-1111-4111-8111-111111111111';

describe('library routes (plan M1)', () => {
  it('adds the library to library routes only', () => {
    expect(libraryPath('/api/timeline/index', LIB)).toBe(`/api/libraries/${LIB}/timeline/index`);
    expect(libraryPath('/api/media/h/x/thumb', LIB)).toBe(`/api/libraries/${LIB}/media/h/x/thumb`);
    expect(libraryPath('/api/auth/session', LIB)).toBe('/api/auth/session');
    expect(libraryPath('/api/libraries', LIB)).toBe('/api/libraries');
    expect(() => libraryPath('/api/counts', undefined)).toThrow(/no library/);
  });

  it('sends the method, headers and body to the library URL', async () => {
    const seen: { url: string; method: string; body: string; type: string | null }[] = [];
    const fetch = async (input: Request) => {
      seen.push({
        url: input.url,
        method: input.method,
        body: await input.text(),
        type: input.headers.get('content-type'),
      });
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    };
    const api = createApiClient('http://x', { fetch: fetch as never, libraryId: () => LIB });
    await api.POST('/api/albums', { body: { title: 'T' } as never });
    await api.GET('/api/auth/session');
    expect(seen[0]).toEqual({
      url: `http://x/api/libraries/${LIB}/albums`,
      method: 'POST',
      body: JSON.stringify({ title: 'T' }),
      type: 'application/json',
    });
    expect(seen[1]!.url).toBe('http://x/api/auth/session');
  });
});
