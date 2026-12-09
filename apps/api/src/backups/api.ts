import type { BackupsResponse } from '@photos/shared';
import type { PgBoss } from 'pg-boss';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { Queues } from '../jobs/queues.ts';
import type { BackupApi } from '../routes/backups.ts';
import { backupHealth } from './health.ts';
import { listRuns } from './service.ts';

export function createBackupApi(
  db: Db,
  boss: Pick<PgBoss, 'send'>,
  config: Pick<Config, 'BACKUP_SCHEDULE' | 'BACKUP_RETENTION_DAYS'>,
): BackupApi {
  return {
    async get(): Promise<BackupsResponse> {
      const runs = await listRuns(db);
      const health = backupHealth(runs);
      return {
        state: health.state,
        lastSuccessAt: health.lastSuccessAt?.toISOString() ?? null,
        running: health.running,
        schedule: config.BACKUP_SCHEDULE,
        retentionDays: config.BACKUP_RETENTION_DAYS,
        runs: runs.map((r) => ({
          id: r.id,
          status: r.status,
          trigger: r.trigger,
          startedAt: r.startedAt.toISOString(),
          finishedAt: r.finishedAt?.toISOString() ?? null,
          fileName: r.fileName,
          sizeBytes: r.sizeBytes,
          sha256: r.sha256,
          error: r.error,
          pruned: r.prunedAt !== null,
        })),
      };
    },
    async request() {
      const id = await boss.send(Queues.backup, { trigger: 'manual' });
      return id !== null;
    },
  };
}
