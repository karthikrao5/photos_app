import path from 'node:path';
import type { Config } from '../config.ts';
import type { BlobStore } from './blob-store.ts';
import { folderOriginalStore, type OriginalStore, s3OriginalStore } from './original-store.ts';

/** The deployment's original store (ADR-0014, D14.1): the uploads folder, or the main bucket. */
export function originalStoreFor(config: Config, blob: BlobStore): OriginalStore {
  return config.ORIGINALS_STORE === 'folder'
    ? folderOriginalStore(path.join(config.PHOTOS_SOURCE_DIR, config.PHOTOS_UPLOADS_DIR))
    : s3OriginalStore(blob);
}
