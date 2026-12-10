import type { PgBoss } from 'pg-boss';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type { BlobStore } from '../storage/blob-store.ts';
import { Queues } from '../jobs/queues.ts';
import type { LibraryApi } from '../routes/library.ts';
import { libraryJob, librarySingleton } from '../jobs/library-jobs.ts';
import { pendingDerivativeHashes, resetDerivatives } from './derive.ts';
import { createScanControl, currentScan, libraryStats } from './scans.ts';
import { retryUploads, uploadProblems } from './uploads.ts';

export async function enqueueDerivatives(
  db: Db,
  boss: Pick<PgBoss, 'insert'>,
  only?: string,
): Promise<number> {
  const hashes = await pendingDerivativeHashes(db, only);
  for (let i = 0; i < hashes.length; i += 1000) {
    await boss.insert(
      Queues.derive,
      hashes.slice(i, i + 1000).map((hash) => ({
        data: libraryJob({ hash }),
        singletonKey: librarySingleton(hash),
      })),
    );
  }
  return hashes.length;
}

export function createLibraryApi(
  db: Db,
  boss: Pick<PgBoss, 'send' | 'insert'>,
  blob: BlobStore,
): LibraryApi {
  const control = createScanControl(db, async (runId) => {
    // One scan at a time per library: the scan queue is exclusive per singleton key.
    await boss.send(Queues.scan, libraryJob({ runId }), { singletonKey: librarySingleton() });
  });
  return {
    async startScan() {
      // Only a library with an attached folder has anything to scan (D12.1).
      const r = await db.execute(
        sql`select 1 from sources
            where kind = 'folder' and library_id = current_setting('app.library_id')::uuid`,
      );
      if (!r.rows.length) return { noFolder: true as const };
      return control.start();
    },
    pauseScan: (id) => control.pause(id),
    resumeScan: (id) => control.resume(id),
    cancelScan: (id) => control.cancel(id),
    currentScan: () => currentScan(db),
    stats: () => libraryStats(db),
    async rebuildThumbnails() {
      await resetDerivatives(db, blob);
      await enqueueDerivatives(db, boss);
    },
    uploads: () => uploadProblems(db),
    async retryUploads(id) {
      const ids = await retryUploads(db, id);
      for (const uploadId of ids) await boss.send(Queues.ingestUpload, libraryJob({ uploadId }));
      return ids.length;
    },
  };
}
