import { describe, expect, it } from 'vitest';
import { safeNext } from '../src/auth/plugin.ts';

describe('safeNext (no open redirect after sign-in)', () => {
  it('keeps same-site paths', () => {
    expect(safeNext('/l/abc/albums?x=1#top')).toBe('/l/abc/albums?x=1#top');
    expect(safeNext('/')).toBe('/');
  });
  it.each([
    'https://evil.com',
    '//evil.com',
    '/\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r\n//evil.com',
    '/\\\\evil.com',
    'evil.com',
    '',
    undefined,
    ['/x'],
  ])('refuses %j', (next) => {
    expect(safeNext(next)).toBe('/');
  });
});
