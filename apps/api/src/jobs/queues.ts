import type { PgBoss, Queue } from 'pg-boss';

/** Queue names are part of the API/worker contract: both processes create them on start. */
export const Queues = {
  heartbeat: 'system.heartbeat',
  purgeSessions: 'auth.purge-expired-sessions',
  backup: 'backup.run',
  protectionCheck: 'storage.protection-check',
  scan: 'scan.run',
  derive: 'derive.generate',
  searchReindex: 'search.reindex',
  ingestUpload: 'ingest.upload',
} as const;

type QueueName = (typeof Queues)[keyof typeof Queues];

const queueOptions: Record<QueueName, Omit<Queue, 'name'>> = {
  [Queues.heartbeat]: {},
  [Queues.purgeSessions]: {},
  // At most one backup queued or running. With ORIGINALS_PROTECTION=copy the first run copies
  // every original, which can take hours.
  [Queues.backup]: { policy: 'exclusive', retryLimit: 0, expireInSeconds: 12 * 3600 },
  [Queues.protectionCheck]: { policy: 'exclusive', retryLimit: 0 },
  // One scan at a time. Scans can run for hours on a first import; the heartbeat lets pg-boss
  // notice a dead worker and retry, and the scan resumes from its recorded phase.
  [Queues.scan]: {
    policy: 'exclusive',
    expireInSeconds: 7 * 24 * 3600,
    heartbeatSeconds: 60,
    retryLimit: 5,
    retryDelay: 10,
  },
  [Queues.derive]: { retryLimit: 2, retryDelay: 30 },
  [Queues.searchReindex]: { retryLimit: 3, retryDelay: 30 },
  // Failures are recorded on the upload and retried by an admin (ADR-0012, D12.4).
  [Queues.ingestUpload]: { retryLimit: 0 },
};

export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const [name, options] of Object.entries(queueOptions)) {
    await boss.createQueue(name, options);
  }
}
