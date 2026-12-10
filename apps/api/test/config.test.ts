import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

/** Where uploaded originals go, and how they're protected (ADR-0014, D14.1 and D14.5). */
const base = { DATABASE_URL: 'postgres://x@localhost/x' };

describe('originals store settings', () => {
  it('keeps uploads in the bucket, protected by versioning, by default', () => {
    const c = loadConfig(base);
    expect(c.ORIGINALS_STORE).toBe('s3');
    expect(c.ORIGINALS_PROTECTION).toBe('versioning');
    expect(c.PHOTOS_UPLOADS_DIR).toBe('Uploads');
  });

  it('protects uploads in the originals folder by copying, also when left empty', () => {
    expect(loadConfig({ ...base, ORIGINALS_STORE: 'folder' }).ORIGINALS_PROTECTION).toBe('copy');
    expect(
      loadConfig({ ...base, ORIGINALS_STORE: 'folder', ORIGINALS_PROTECTION: '' })
        .ORIGINALS_PROTECTION,
    ).toBe('copy');
  });

  it('refuses versioning for uploads in the originals folder', () => {
    expect(() =>
      loadConfig({ ...base, ORIGINALS_STORE: 'folder', ORIGINALS_PROTECTION: 'versioning' }),
    ).toThrow(/versioning needs ORIGINALS_STORE=s3/);
  });

  it('takes the uploads folder as one plain folder name', () => {
    for (const bad of ['a/b', '.hidden', '..', 'x\\y']) {
      expect(() => loadConfig({ ...base, PHOTOS_UPLOADS_DIR: bad }), bad).toThrow();
    }
    expect(loadConfig({ ...base, PHOTOS_UPLOADS_DIR: 'Phone uploads' }).PHOTOS_UPLOADS_DIR).toBe(
      'Phone uploads',
    );
  });
});
