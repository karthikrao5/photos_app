import type pg from 'pg';
import sharp from 'sharp';
import type { Db } from '../db/client.ts';
import { withLibrary } from '../db/scope.ts';
import { type BlobStore, keys } from '../storage/blob-store.ts';
import {
  analysisEnabled,
  needsAnalysis,
  releaseAnalysis,
  reserveAnalysis,
  storeAnalysis,
  storeFailure,
} from './analyze.ts';
import { refreshAnalysisText } from '../library/analysis-text.ts';
import { type ModelClient, ModelError } from './model-client.ts';

export interface AnalysisJobDeps {
  pool: pg.Pool;
  /** The scoped database (src/db/scope.ts scopedDb()). */
  db: Db;
  blob: BlobStore;
  client: ModelClient | null;
  now?: () => Date;
}

/** The photo as the model sees it: the preview, at most 1024 px, never the original (A1). */
async function modelImage(blob: BlobStore, libraryId: string, hash: string): Promise<Buffer> {
  const preview = await blob.getBuffer(keys.derived(libraryId, hash, 'preview'));
  return sharp(preview)
    .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
}

export type AnalysisOutcome = 'done' | 'failed' | 'skipped' | 'waiting';

/**
 * Analyzes one photo content (ADR-0015). Checks and storage run in the library's scope; the
 * model call runs outside it. Throws a retryable error for pg-boss to retry unless `lastTry`;
 * then the photo is recorded as failed.
 */
export async function analyzePhoto(
  deps: AnalysisJobDeps,
  libraryId: string,
  hash: string,
  lastTry: boolean,
): Promise<AnalysisOutcome> {
  const { client } = deps;
  if (!client) return 'skipped';
  const now = deps.now?.() ?? new Date();
  const scoped = <T>(fn: () => Promise<T>) => withLibrary(deps.pool, libraryId, null, fn);

  const image = await scoped(async () => {
    // Off, or analyzed meanwhile: nothing is sent (D15.6).
    if (!(await analysisEnabled(deps.db)) || !(await needsAnalysis(deps.db, hash))) {
      return 'skipped' as const;
    }
    if (!(await reserveAnalysis(deps.db, now))) return 'waiting' as const;
    try {
      return await modelImage(deps.blob, libraryId, hash);
    } catch (err) {
      await releaseAnalysis(deps.db, now);
      throw err;
    }
  });
  if (image === 'skipped' || image === 'waiting') return image;

  try {
    const result = await client.analyzeImage(image);
    await scoped(async () => {
      // Switched off while the model was busy: drop the answer and give the analysis back.
      if (!(await analysisEnabled(deps.db))) return releaseAnalysis(deps.db, now);
      await storeAnalysis(deps.db, hash, client.model, result);
      await refreshAnalysisText(deps.db, { hashes: [hash] });
    });
    return 'done';
  } catch (err) {
    await scoped(() => releaseAnalysis(deps.db, now));
    const retry = err instanceof ModelError ? err.retryable : true;
    if (retry && !lastTry) throw err;
    await scoped(() => storeFailure(deps.db, hash, client.model, (err as Error).message));
    return 'failed';
  }
}
