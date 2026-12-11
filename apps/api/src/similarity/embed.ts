import { sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { type BlobStore, keys } from '../storage/blob-store.ts';
import { Queues } from '../jobs/queues.ts';
import { libraryJob, librarySingleton } from '../jobs/library-jobs.ts';
import { CLIP_MODEL, type ImageEmbedder, vectorLiteral } from './clip.ts';

/**
 * Image embeddings (ADR-0016, D16.4, D16.5): one per photo content, from its preview, made on
 * the server. Every library gets them, whether or not analysis is on: nothing leaves the
 * installation and nothing is counted against an allowance.
 */

const SWEEP_BATCH = 5000;

/** Contents with a ready preview and no embedding from the current model, newest first. */
export async function pendingEmbeddings(db: Db, limit = SWEEP_BATCH): Promise<string[]> {
  const r = await db.execute<{ content_hash: string }>(sql`
    select d.content_hash
    from derivatives d
    join files f on f.content_hash = d.content_hash and f.role = 'primary' and f.missing_since is null
    join items i on i.id = f.item_id
    left join image_embeddings e on e.content_hash = d.content_hash and e.model = ${CLIP_MODEL}
    where d.kind = 'preview' and d.status = 'ready' and e.content_hash is null
    group by d.content_hash
    order by max(i.eff_sort_at) desc nulls last
    limit ${limit}`);
  return r.rows.map((x) => x.content_hash);
}

type Boss = Pick<PgBoss, 'insert'>;

export async function queueEmbeddings(boss: Boss, hashes: string[], priority = 0) {
  for (let i = 0; i < hashes.length; i += 1000) {
    await boss.insert(
      Queues.embed,
      hashes.slice(i, i + 1000).map((hash) => ({
        data: libraryJob({ hash }),
        singletonKey: librarySingleton(hash),
        priority,
      })),
    );
  }
}

/** Queues what's missing in the current library (on start, hourly, after a restore). */
export async function sweepEmbeddings(db: Db, boss: Boss): Promise<number> {
  const hashes = await pendingEmbeddings(db);
  await queueEmbeddings(boss, hashes);
  return hashes.length;
}

/** Embeds one content in the current library; skips what's done or has no preview. */
export async function embedPhoto(
  db: Db,
  blob: BlobStore,
  embedder: ImageEmbedder,
  libraryId: string,
  hash: string,
): Promise<'done' | 'skipped'> {
  const [have] = (
    await db.execute<{ ok: boolean }>(sql`
      select (select model = ${CLIP_MODEL} from image_embeddings where content_hash = ${hash}) as ok`)
  ).rows;
  if (have?.ok) return 'skipped';
  let preview: Buffer;
  try {
    preview = await blob.getBuffer(keys.derived(libraryId, hash, 'preview'));
  } catch {
    return 'skipped';
  }
  const v = await embedder.embedImage(preview);
  await db.execute(sql`
    insert into image_embeddings (content_hash, embedding, model)
    values (${hash}, ${vectorLiteral(v)}::halfvec, ${CLIP_MODEL})
    on conflict (library_id, content_hash)
    do update set embedding = excluded.embedding, model = excluded.model, created_at = now()`);
  return 'done';
}

/** Photo contents in the library, and how many have an embedding from the current model. */
export async function similarityProgress(db: Db): Promise<{ total: number; done: number }> {
  const [r] = (
    await db.execute<{ total: number; done: number }>(sql`
      with c as (
        select distinct f.content_hash from files f
        join derivatives d on d.content_hash = f.content_hash and d.kind = 'preview' and d.status = 'ready'
        where f.role = 'primary' and f.missing_since is null
      )
      select count(*)::int as total,
        count(e.content_hash)::int as done
      from c left join image_embeddings e on e.content_hash = c.content_hash and e.model = ${CLIP_MODEL}`)
  ).rows;
  return r ?? { total: 0, done: 0 };
}
