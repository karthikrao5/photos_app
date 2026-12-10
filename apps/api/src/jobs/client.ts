import { PgBoss } from 'pg-boss';
import { ensureQueues } from './queues.ts';

/**
 * pg-boss instance. The worker runs maintenance and schedules; the API only sends jobs.
 */
export async function startBoss(databaseUrl: string, role: 'api' | 'worker'): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: databaseUrl,
    schema: 'pgboss',
    // The migrate step creates this schema and gives it to the app's role (src/db/roles.ts);
    // that role may not create schemas itself.
    createSchema: false,
    supervise: role === 'worker',
    schedule: role === 'worker',
  });
  // pg-boss retries on its own after connection loss; log a single line, not the whole client.
  boss.on('error', (err: Error & { code?: string }) =>
    console.error(`[pg-boss] ${err.code ?? 'error'}: ${err.message}`),
  );
  await boss.start();
  await ensureQueues(boss);
  return boss;
}
