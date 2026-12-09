import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';

type Exec = Pick<Db, 'execute'>;
const BATCH = 5000;

/** Recomputes items.search_text (D5.4) with the photos_search_texts() SQL function. */
export async function refreshSearchText(db: Exec, itemIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(itemIds)];
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    await db.execute(sql`
      update items i set search_text = s.text
      from photos_search_texts(${`{${chunk.join(',')}}`}::uuid[]) s
      where i.id = s.id and i.search_text is distinct from s.text`);
  }
}

/** Reindexes every member of an album, e.g. after it was renamed. */
export async function refreshAlbumSearchText(db: Exec, albumId: string): Promise<number> {
  const r = await db.execute<{ item_id: string }>(
    sql`select item_id from album_items where album_id = ${albumId}`,
  );
  await refreshSearchText(
    db,
    r.rows.map((x) => x.item_id),
  );
  return r.rows.length;
}
