import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';

type Exec = Pick<Db, 'execute'>;
const BATCH = 5000;
const uuidArray = (ids: string[]) => `{${ids.join(',')}}`;

export type AnalysisTextScope = { hashes: string[] } | { itemIds: string[] } | 'all';

/**
 * Copies what analysis says about each item's photo onto the item (ADR-0015, D15.3;
 * ADR-0016, D16.4): `analysis_text` (description, text in the image and suggested tags that
 * aren't hidden, lower-cased) for plain words, and `analysis_categories` for `category:`. Only
 * these two derived columns are written; curated metadata is never touched.
 */
export async function refreshAnalysisText(db: Exec, scope: AnalysisTextScope): Promise<void> {
  if (scope === 'all') return refreshWhere(db, sql`true`);
  if ('hashes' in scope) {
    const hashes = [...new Set(scope.hashes)];
    for (let i = 0; i < hashes.length; i += BATCH) {
      const chunk = JSON.stringify(hashes.slice(i, i + BATCH));
      await refreshWhere(
        db,
        sql`f.content_hash in (select jsonb_array_elements_text(${chunk}::jsonb))`,
      );
    }
    return;
  }
  const ids = [...new Set(scope.itemIds)];
  for (let i = 0; i < ids.length; i += BATCH) {
    await refreshWhere(db, sql`f.item_id = any(${uuidArray(ids.slice(i, i + BATCH))}::uuid[])`);
  }
}

async function refreshWhere(db: Exec, where: ReturnType<typeof sql>) {
  await db.execute(sql`
    with s as (
      select distinct on (f.item_id) f.item_id as id,
        coalesce(lower(concat_ws(' ', r.description, r.ocr_text,
          (select string_agg(t.tag, ' ' order by t.tag) from analysis_tags t
           where t.content_hash = f.content_hash and t.hidden_at is null))), '') as text,
        coalesce((select array_agg(lower(c::text) order by c) from unnest(r.categories) c),
          '{}') as categories
      from files f
      left join analysis_results r on r.content_hash = f.content_hash and r.status = 'done'
      where f.role = 'primary' and (${where})
      order by f.item_id, r.content_hash nulls last),
    -- Rows are locked in id order, as every bulk update of items does, so two of them
    -- touching the same items wait for each other instead of deadlocking.
    l as (
      select i.id from items i join s on s.id = i.id
      where i.analysis_text is distinct from s.text or i.analysis_categories is distinct from s.categories
      order by i.id
      for update of i)
    update items i set analysis_text = s.text, analysis_categories = s.categories
    from s join l on l.id = s.id
    where i.id = s.id`);
}
