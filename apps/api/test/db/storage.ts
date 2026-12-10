import { inject } from 'vitest';
import type { S3Settings } from '../../src/config.ts';
import { createBlobStore } from '../../src/storage/blob-store.ts';

/** The test buckets in the dev object storage (see global-setup.ts). */
export function testS3(): { main: S3Settings; backups: S3Settings } {
  return JSON.parse(inject('testS3'));
}

export function testStores() {
  const s = testS3();
  return { blob: createBlobStore(s.main), backups: createBlobStore(s.backups) };
}
