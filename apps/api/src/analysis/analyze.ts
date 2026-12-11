import { and, eq, sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { analysisResults, analysisTags, settings } from '../db/schema.ts';
import { libraryJob, librarySingleton } from '../jobs/library-jobs.ts';
import { refreshAnalysisText } from '../library/analysis-text.ts';
import { foldPlace } from '../library/places.ts';
import { Queues } from '../jobs/queues.ts';
import type { ImageAnalysis } from './model-client.ts';

/**
 * Photo analysis in one library (ADR-0015). Everything here runs in a library scope; model
 * calls happen outside it (src/worker.ts), so no connection waits on the model.
 */

/** Priorities in the analysis queue: new photos before existing ones (D15.4). */
export const PRIORITY_NEW = 10;
export const PRIORITY_BACKFILL = 0;
/** At most this many photos are queued per library per sweep. */
const SWEEP_BATCH = 5000;

const ENABLED_KEY = 'analysisEnabled';

/** Whether the library's admin has analysis on (D15.6). On unless switched off. */
export async function analysisEnabled(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, ENABLED_KEY));
  return row?.value !== false;
}

/** This month's key in analysis_usage, by UTC calendar month. */
export const monthOf = (d = new Date()) => `${d.toISOString().slice(0, 7)}-01`;

export interface Allowance {
  /** Null: unlimited. */
  limit: number | null;
  used: number;
}

export async function allowance(db: Db, now = new Date()): Promise<Allowance> {
  const r = await db.execute<{ limit: number | null; used: number }>(sql`
    select l.analysis_allowance as limit,
      coalesce((select count from analysis_usage u where u.month = ${monthOf(now)}), 0)::int as used
    from libraries l where l.id = current_setting('app.library_id')::uuid`);
  return r.rows[0] ?? { limit: 0, used: 0 };
}

/**
 * Takes one analysis from this month's allowance, or returns false when it's used up. Taken
 * before the model is called, so parallel workers can't overshoot; given back if it fails.
 */
export async function reserveAnalysis(db: Db, now = new Date()): Promise<boolean> {
  const r = await db.execute(sql`
    insert into analysis_usage (month, count)
    select ${monthOf(now)}, 1
    from libraries l where l.id = current_setting('app.library_id')::uuid
      and (l.analysis_allowance is null or l.analysis_allowance > 0)
    on conflict (library_id, month) do update set count = analysis_usage.count + 1
      where (select analysis_allowance from libraries
             where id = current_setting('app.library_id')::uuid) is null
         or analysis_usage.count < (select analysis_allowance from libraries
             where id = current_setting('app.library_id')::uuid)
    returning count`);
  return (r.rowCount ?? 0) > 0;
}

export async function releaseAnalysis(db: Db, now = new Date()): Promise<void> {
  await db.execute(
    sql`update analysis_usage set count = greatest(count - 1, 0) where month = ${monthOf(now)}`,
  );
}

/** Whether `hash` still needs analysis: no result yet, or one marked for re-analysis. */
export async function needsAnalysis(db: Db, hash: string): Promise<boolean> {
  const [r] = await db
    .select({ stale: analysisResults.stale })
    .from(analysisResults)
    .where(eq(analysisResults.contentHash, hash));
  return !r || r.stale;
}

/**
 * Stores a result, replacing any earlier one. Suggested tags are replaced too, except hidden
 * ones, which stay hidden (D15.7).
 */
export async function storeAnalysis(db: Db, hash: string, model: string, a: ImageAnalysis) {
  await db.transaction(async (tx) => {
    const values = {
      contentHash: hash,
      status: 'done' as const,
      model,
      analyzedAt: new Date(),
      error: null,
      stale: false,
      description: a.description,
      ocrText: a.ocrText,
      categories: a.categories,
      placeGuess: a.placeGuess?.name ?? null,
      placeGuessKind: a.placeGuess?.kind ?? null,
      placeGuessKey: a.placeGuess ? foldPlace(a.placeGuess.name) : null,
    };
    await tx
      .insert(analysisResults)
      .values(values)
      .onConflictDoUpdate({
        target: [analysisResults.libraryId, analysisResults.contentHash],
        set: values,
      });
    await tx
      .delete(analysisTags)
      .where(and(eq(analysisTags.contentHash, hash), sql`${analysisTags.hiddenAt} is null`));
    if (a.tags.length) {
      await tx
        .insert(analysisTags)
        .values(a.tags.map((tag) => ({ contentHash: hash, tag })))
        .onConflictDoNothing();
    }
  });
}

/** Records a photo the model couldn't analyze; it isn't tried again until re-analysis. */
export async function storeFailure(db: Db, hash: string, model: string, error: string) {
  const values = {
    contentHash: hash,
    status: 'failed' as const,
    model,
    analyzedAt: new Date(),
    error: error.slice(0, 500),
    stale: false,
  };
  // A photo with an earlier good result keeps it: only its re-analysis failed.
  await db
    .insert(analysisResults)
    .values(values)
    .onConflictDoUpdate({
      target: [analysisResults.libraryId, analysisResults.contentHash],
      set: { stale: false, error: values.error, analyzedAt: values.analyzedAt },
    });
}

/**
 * Photo contents with a preview and no current result, newest first: what the sweep queues.
 * Rejected and trashed photos count too (D15.4).
 */
export async function pendingAnalysisHashes(db: Db, limit = SWEEP_BATCH): Promise<string[]> {
  const r = await db.execute<{ content_hash: string }>(sql`
    select d.content_hash
    from derivatives d
    join files f on f.content_hash = d.content_hash and f.role = 'primary' and f.missing_since is null
    join items i on i.id = f.item_id
    left join analysis_results r on r.content_hash = d.content_hash
    where d.kind = 'preview' and d.status = 'ready' and (r.content_hash is null or r.stale)
    group by d.content_hash
    order by max(i.eff_sort_at) desc nulls last
    limit ${limit}`);
  return r.rows.map((x) => x.content_hash);
}

type Boss = Pick<PgBoss, 'insert'>;

/** Queues analysis of the given contents (deduplicated per library by the singleton key). */
export async function queueAnalysis(boss: Boss, hashes: string[], priority: number) {
  for (let i = 0; i < hashes.length; i += 1000) {
    await boss.insert(
      Queues.analysis,
      hashes.slice(i, i + 1000).map((hash) => ({
        data: libraryJob({ hash }),
        singletonKey: librarySingleton(hash),
        priority,
      })),
    );
  }
}

/**
 * Queues what's waiting, up to what the allowance has left this month (D15.4, D15.5). Run
 * hourly per library, and when analysis is switched on or re-analysis starts.
 */
export async function sweepAnalysis(db: Db, boss: Boss, now = new Date()): Promise<number> {
  if (!(await analysisEnabled(db))) return 0;
  const a = await allowance(db, now);
  const room = a.limit === null ? SWEEP_BATCH : Math.min(SWEEP_BATCH, a.limit - a.used);
  if (room <= 0) return 0;
  const hashes = await pendingAnalysisHashes(db, room);
  await queueAnalysis(boss, hashes, PRIORITY_BACKFILL);
  return hashes.length;
}

/** After a new photo's preview is made: queue it ahead of the backlog. */
export async function queueNewPhoto(db: Db, boss: Boss, hash: string): Promise<boolean> {
  if (!(await analysisEnabled(db)) || !(await needsAnalysis(db, hash))) return false;
  await queueAnalysis(boss, [hash], PRIORITY_NEW);
  return true;
}

/**
 * Switches analysis on or off (D15.6). Off deletes the library's results and suggestions;
 * accepted tags are curated tags and stay. Queued jobs find it off and send nothing.
 */
export async function setAnalysisEnabled(db: Db, boss: Boss, enabled: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(settings)
      .values({ key: ENABLED_KEY, value: enabled })
      .onConflictDoUpdate({
        target: [settings.libraryId, settings.key],
        set: { value: enabled, updatedAt: new Date() },
      });
    if (!enabled) {
      await tx.delete(analysisTags);
      await tx.delete(analysisResults);
      await refreshAnalysisText(tx, 'all');
    }
  });
  if (enabled) await sweepAnalysis(db, boss);
}

/** Re-analysis (D15.7): every result is marked stale, then queued like a backfill. */
export async function startReanalysis(db: Db, boss: Boss): Promise<number> {
  const r = await db
    .update(analysisResults)
    .set({ stale: true })
    .returning({ hash: sql`1` });
  await sweepAnalysis(db, boss);
  return r.length;
}

/** Results of contents no file in the library has any more (after Forget). */
export async function dropOrphanedAnalysis(db: Db): Promise<void> {
  for (const t of ['analysis_tags', 'analysis_results', 'image_embeddings'] as const) {
    await db.execute(sql`
      delete from ${sql.identifier(t)} r
      where not exists (select 1 from files f where f.content_hash = r.content_hash)`);
  }
}

export interface AnalysisProgress {
  enabled: boolean;
  /** Photo contents in the library. */
  total: number;
  done: number;
  failed: number;
  /** Waiting for analysis, including those waiting for the allowance. */
  waiting: number;
  /** Of `waiting`, how many wait for next month's allowance. */
  waitingForAllowance: number;
  allowance: Allowance;
}

export async function analysisProgress(db: Db, now = new Date()): Promise<AnalysisProgress> {
  const [enabled, a, counts] = await Promise.all([
    analysisEnabled(db),
    allowance(db, now),
    db
      .execute<{ total: number; done: number; failed: number }>(
        sql`
      with c as (
        select distinct f.content_hash from files f
        join derivatives d on d.content_hash = f.content_hash and d.kind = 'preview'
        where f.role = 'primary' and f.missing_since is null)
      select count(*)::int as total,
        count(*) filter (where r.status = 'done' and not r.stale)::int as done,
        count(*) filter (where r.status = 'failed' and not r.stale)::int as failed
      from c left join analysis_results r on r.content_hash = c.content_hash`,
      )
      .then((r) => r.rows[0]!),
  ]);
  const waiting = enabled ? Math.max(0, counts.total - counts.done - counts.failed) : 0;
  const left = a.limit === null ? Infinity : Math.max(0, a.limit - a.used);
  return {
    enabled,
    total: counts.total,
    done: enabled ? counts.done : 0,
    failed: enabled ? counts.failed : 0,
    waiting,
    waitingForAllowance: Number.isFinite(left) ? Math.max(0, waiting - left) : 0,
    allowance: a,
  };
}
