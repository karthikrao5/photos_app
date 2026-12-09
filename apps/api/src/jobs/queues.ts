import type { PgBoss, Queue } from 'pg-boss';

/** Queue names are part of the API/worker contract: both processes create them on start. */
export const Queues = {
  heartbeat: 'system.heartbeat',
  purgeSessions: 'auth.purge-expired-sessions',
  backup: 'backup.run',
} as const;

type QueueName = (typeof Queues)[keyof typeof Queues];

const queueOptions: Record<QueueName, Omit<Queue, 'name'>> = {
  [Queues.heartbeat]: {},
  [Queues.purgeSessions]: {},
  // At most one backup queued or running.
  [Queues.backup]: { policy: 'exclusive', retryLimit: 0 },
};

export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const [name, options] of Object.entries(queueOptions)) {
    await boss.createQueue(name, options);
  }
}
