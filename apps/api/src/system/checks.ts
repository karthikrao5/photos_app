import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import type { CheckStatus, SystemStatusResponse } from '@photos/shared';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { getMetaUpdatedAt, META_WORKER_HEARTBEAT } from '../db/meta.ts';
import { backupHealth } from '../backups/health.ts';
import { listRuns } from '../backups/service.ts';
import type { BlobStore } from '../storage/blob-store.ts';

/** The worker writes a heartbeat every minute; allow a few missed beats before flagging it. */
export const WORKER_STALE_AFTER_MS = 3 * 60_000;

async function canAccess(p: string, mode: number): Promise<boolean> {
  try {
    await access(p, mode);
    return true;
  } catch {
    return false;
  }
}

export interface SystemChecks {
  database(): Promise<SystemStatusResponse['database']>;
  workerHeartbeat(): Promise<Date | null>;
  pathAccess(p: string): Promise<{ readable: boolean; writable: boolean }>;
  backup(): Promise<{ state: SystemStatusResponse['backup']['state']; lastSuccessAt: Date | null }>;
  /** Whether each bucket answers (ADR-0012, D12.5). */
  storage(): Promise<{ name: string; reachable: boolean }[]>;
}

export function createSystemChecks(
  db: Db,
  stores?: { main: BlobStore; backups: BlobStore },
): SystemChecks {
  return {
    async storage() {
      if (!stores) return [];
      return Promise.all(
        [stores.main, stores.backups].map(async (s) => ({
          name: s.bucket,
          reachable: await s.isAvailable(),
        })),
      );
    },
    async database() {
      const started = performance.now();
      try {
        await db.execute(sql`select 1`);
        return { status: 'ok', latencyMs: Math.round(performance.now() - started) };
      } catch (err) {
        return { status: 'error', latencyMs: null, error: (err as Error).message };
      }
    },
    async workerHeartbeat() {
      return getMetaUpdatedAt(db, META_WORKER_HEARTBEAT);
    },
    async pathAccess(p) {
      const [readable, writable] = await Promise.all([
        canAccess(p, constants.R_OK | constants.X_OK),
        canAccess(p, constants.W_OK),
      ]);
      return { readable, writable };
    },
    async backup() {
      return backupHealth(await listRuns(db, 20));
    },
  };
}

const rank: Record<CheckStatus, number> = { ok: 0, degraded: 1, error: 2 };
const worst = (...s: CheckStatus[]): CheckStatus =>
  s.reduce((a, b) => (rank[b] > rank[a] ? b : a), 'ok');

export async function collectStatus(
  checks: SystemChecks,
  config: Pick<Config, 'APP_VERSION' | 'PHOTOS_SOURCE_DIR' | 'ORIGINALS_STORE'>,
  now = new Date(),
): Promise<SystemStatusResponse> {
  const [database, source, buckets] = await Promise.all([
    checks.database(),
    checks.pathAccess(config.PHOTOS_SOURCE_DIR),
    checks.storage(),
  ]);

  const dbOk = database.status === 'ok';
  const heartbeat = dbOk ? await checks.workerHeartbeat().catch(() => null) : null;
  const backup = dbOk ? await checks.backup().catch(() => null) : null;
  const backupStatus: CheckStatus =
    backup === null || backup.state === 'failing'
      ? 'error'
      : backup.state === 'ok'
        ? 'ok'
        : 'degraded';
  const workerStatus: CheckStatus =
    heartbeat === null
      ? 'error'
      : now.getTime() - heartbeat.getTime() > WORKER_STALE_AFTER_MS
        ? 'degraded'
        : 'ok';

  // An unavailable source is an expected state (unmounted share): previews and metadata
  // still work. With uploads in the originals folder it must be writable (ADR-0014, D14.2);
  // otherwise a *writable* mount is flagged, since nothing should write to it.
  const sourceStatus: CheckStatus =
    !source.readable || source.writable !== (config.ORIGINALS_STORE === 'folder')
      ? 'degraded'
      : 'ok';
  const storageStatus: CheckStatus = buckets.every((b) => b.reachable) ? 'ok' : 'error';

  return {
    status: worst(database.status, workerStatus, sourceStatus, storageStatus, backupStatus),
    version: config.APP_VERSION,
    database,
    worker: { status: workerStatus, lastHeartbeatAt: heartbeat?.toISOString() ?? null },
    source: { status: sourceStatus, path: config.PHOTOS_SOURCE_DIR, ...source },
    storage: { status: storageStatus, buckets },
    backup: {
      status: backupStatus,
      state: backup?.state ?? 'failing',
      lastSuccessAt: backup?.lastSuccessAt?.toISOString() ?? null,
    },
  };
}
