import type { ScanRun, LibraryStats } from '@photos/shared';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { scanEntries, scanRuns } from '../db/schema.ts';

const ACTIVE = ['queued', 'running', 'paused'] as const;

export type ControlResult = 'ok' | 'not_found' | 'invalid_state';

/** Scan control used by the API; the worker does the work (scanner.ts). */
export function createScanControl(db: Db, enqueue: (runId: string) => Promise<void>) {
  return {
    async active() {
      const [run] = await db
        .select()
        .from(scanRuns)
        .where(inArray(scanRuns.status, [...ACTIVE]))
        .orderBy(desc(scanRuns.createdAt))
        .limit(1);
      return run ?? null;
    },

    /** Starts a scan unless one is already queued, running or paused. */
    async start(): Promise<{ id: string } | { activeId: string }> {
      const existing = await this.active();
      if (existing) return { activeId: existing.id };
      const [run] = await db.insert(scanRuns).values({}).returning({ id: scanRuns.id });
      await enqueue(run!.id);
      return run!;
    },

    async pause(id: string): Promise<ControlResult> {
      const [run] = await db.select().from(scanRuns).where(eq(scanRuns.id, id));
      if (!run) return 'not_found';
      if (run.status === 'queued') {
        await db.update(scanRuns).set({ status: 'paused' }).where(eq(scanRuns.id, id));
        return 'ok';
      }
      if (run.status !== 'running') return 'invalid_state';
      await db.update(scanRuns).set({ pauseRequested: true }).where(eq(scanRuns.id, id));
      return 'ok';
    },

    async resume(id: string): Promise<ControlResult> {
      const [run] = await db.select().from(scanRuns).where(eq(scanRuns.id, id));
      if (!run) return 'not_found';
      if (run.status !== 'paused') return 'invalid_state';
      await db
        .update(scanRuns)
        .set({ status: 'queued', pauseRequested: false })
        .where(eq(scanRuns.id, id));
      await enqueue(id);
      return 'ok';
    },

    async cancel(id: string): Promise<ControlResult> {
      const [run] = await db.select().from(scanRuns).where(eq(scanRuns.id, id));
      if (!run) return 'not_found';
      if (run.status === 'paused' || run.status === 'queued') {
        await db
          .update(scanRuns)
          .set({ status: 'cancelled', finishedAt: new Date() })
          .where(eq(scanRuns.id, id));
        await db.delete(scanEntries).where(eq(scanEntries.runId, id));
        return 'ok';
      }
      if (run.status !== 'running') return 'invalid_state';
      await db.update(scanRuns).set({ cancelRequested: true }).where(eq(scanRuns.id, id));
      return 'ok';
    },
  };
}

export type ScanControl = ReturnType<typeof createScanControl>;

/** The latest scan (active, or the last finished one) with live progress. */
export async function currentScan(db: Db): Promise<ScanRun | null> {
  const [run] = await db.select().from(scanRuns).orderBy(desc(scanRuns.createdAt)).limit(1);
  if (!run) return null;
  const counts = await db
    .select({ state: scanEntries.state, n: sql<number>`count(*)::int` })
    .from(scanEntries)
    .where(eq(scanEntries.runId, run.id))
    .groupBy(scanEntries.state);
  const by = Object.fromEntries(counts.map((c) => [c.state, c.n])) as Record<string, number>;
  const c = run.counters as Record<string, unknown>;
  const ignored = (c.ignored ?? {}) as Record<string, number>;
  const num = (k: string) => (typeof c[k] === 'number' ? (c[k] as number) : 0);
  return {
    id: run.id,
    status: run.status,
    phase: run.phase,
    pauseRequested: run.pauseRequested,
    cancelRequested: run.cancelRequested,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    error: run.error,
    progress: {
      discovered: Object.values(by).reduce((a, b) => a + b, 0),
      pending: by.pending ?? 0,
      hashed: by.hashed ?? 0,
      unchanged: by.unchanged ?? 0,
      errors: by.error ?? 0,
    },
    result: {
      new: num('new'),
      changed: num('changed'),
      moved: num('moved'),
      reappeared: num('reappeared'),
      duplicate: num('duplicate'),
      missing: num('missing'),
    },
    ignored: { video: ignored.video ?? 0, raw: ignored.raw ?? 0, other: ignored.other ?? 0 },
  };
}

export async function libraryStats(db: Db): Promise<LibraryStats> {
  const r = await db.execute<Record<string, number>>(sql`
    select
      (select count(*)::int from items) as items,
      (select count(*)::int from items where inbox and trashed_at is null) as inbox,
      (select count(*)::int from items where missing) as missing,
      (select count(*)::int from files where role = 'duplicate') as duplicate_files,
      (select count(*)::int from derivatives where kind = 'thumb' and status = 'pending') as thumbs_pending,
      (select count(*)::int from derivatives where kind = 'thumb' and status = 'ready') as thumbs_ready,
      (select count(*)::int from derivatives where kind = 'thumb' and status = 'failed') as thumbs_failed`);
  const s = r.rows[0]!;
  return {
    items: s.items!,
    inbox: s.inbox!,
    missing: s.missing!,
    duplicateFiles: s.duplicate_files!,
    thumbnails: { pending: s.thumbs_pending!, ready: s.thumbs_ready!, failed: s.thumbs_failed! },
  };
}
