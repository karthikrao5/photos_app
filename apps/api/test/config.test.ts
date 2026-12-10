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

describe('analysis settings', () => {
  it('has no model service by default, and needs a model name with one', () => {
    expect(loadConfig(base).ANALYSIS_BASE_URL).toBeUndefined();
    expect(() => loadConfig({ ...base, ANALYSIS_BASE_URL: 'http://m:8000/v1' })).toThrow(
      /ANALYSIS_MODEL is required/,
    );
    const c = loadConfig({ ...base, ANALYSIS_BASE_URL: 'http://m:8000/v1/', ANALYSIS_MODEL: 'q' });
    expect(c.ANALYSIS_BASE_URL).toBe('http://m:8000/v1');
    expect(c.DEFAULT_ANALYSIS_ALLOWANCE).toBeUndefined();
    expect(
      loadConfig({ ...base, DEFAULT_ANALYSIS_ALLOWANCE: '2000' }).DEFAULT_ANALYSIS_ALLOWANCE,
    ).toBe(2000);
  });
});
