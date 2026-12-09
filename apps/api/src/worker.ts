import { PgBoss } from 'pg-boss';
import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { META_WORKER_HEARTBEAT, setMeta } from './db/meta.ts';
import { createSessionStore } from './auth/sessions.ts';
import { Queues } from './jobs/queues.ts';

// Background worker: runs from the same image as the API with a different command, so it can
// be scaled or deployed separately. Later it will run scans and thumbnail generation.
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const boss = new PgBoss({ connectionString: config.DATABASE_URL, schema: 'pgboss' });
// pg-boss retries on its own after connection loss; log a single line, not the whole client.
boss.on('error', (err: Error & { code?: string }) =>
  console.error(`[pg-boss] ${err.code ?? 'error'}: ${err.message}`),
);

await boss.start();
await boss.createQueue(Queues.heartbeat);

await boss.work(Queues.heartbeat, async () => {
  await setMeta(db, META_WORKER_HEARTBEAT, { at: new Date().toISOString() });
});
await boss.schedule(Queues.heartbeat, '* * * * *');
await boss.send(Queues.heartbeat, {});

const sessions = createSessionStore(db);
await boss.createQueue(Queues.purgeSessions);
await boss.work(Queues.purgeSessions, async () => {
  const n = await sessions.purgeExpired();
  if (n > 0) console.log(`purged ${n} expired sessions`);
});
await boss.schedule(Queues.purgeSessions, '17 3 * * *');
console.log('worker started');

const shutdown = async (signal: string) => {
  console.log(`worker shutting down (${signal})`);
  await boss.stop({ graceful: true });
  await pool.end();
  process.exit(0);
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
