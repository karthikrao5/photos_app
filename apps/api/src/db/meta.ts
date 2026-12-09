import { eq, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { appMeta } from './schema.ts';

export const META_WORKER_HEARTBEAT = 'worker.heartbeat';

export async function setMeta(db: Db, key: string, value: unknown): Promise<void> {
  await db
    .insert(appMeta)
    .values({ key, value })
    .onConflictDoUpdate({ target: appMeta.key, set: { value, updatedAt: sql`now()` } });
}

export async function getMetaUpdatedAt(db: Db, key: string): Promise<Date | null> {
  const rows = await db
    .select({ updatedAt: appMeta.updatedAt })
    .from(appMeta)
    .where(eq(appMeta.key, key));
  return rows[0]?.updatedAt ?? null;
}
