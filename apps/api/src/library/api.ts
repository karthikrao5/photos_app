import type { PgBoss } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { Queues } from '../jobs/queues.ts';
import type { LibraryApi } from '../routes/library.ts';
import { pendingDerivativeHashes, resetDerivatives } from './derive.ts';
import { createScanControl, currentScan, libraryStats } from './scans.ts';

export async function enqueueDerivatives(db: Db, boss: Pick<PgBoss, 'insert'>): Promise<number> {
  const hashes = await pendingDerivativeHashes(db);
  for (let i = 0; i < hashes.length; i += 1000) {
    await boss.insert(
      Queues.derive,
      hashes.slice(i, i + 1000).map((hash) => ({ data: { hash }, singletonKey: hash })),
    );
  }
  return hashes.length;
}

export function createLibraryApi(
  db: Db,
  boss: Pick<PgBoss, 'send' | 'insert'>,
  dataDir: string,
): LibraryApi {
  const control = createScanControl(db, async (runId) => {
    await boss.send(Queues.scan, { runId });
  });
  return {
    startScan: () => control.start(),
    pauseScan: (id) => control.pause(id),
    resumeScan: (id) => control.resume(id),
    cancelScan: (id) => control.cancel(id),
    currentScan: () => currentScan(db),
    stats: () => libraryStats(db),
    async rebuildThumbnails() {
      await resetDerivatives(db, dataDir);
      await enqueueDerivatives(db, boss);
    },
  };
}
