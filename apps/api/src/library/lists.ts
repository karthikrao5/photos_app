import { and, type SQL, sql } from 'drizzle-orm';
import { items } from '../db/schema.ts';
import { isRanked, parseSearch, type SearchQuery, wantsRejected } from '@photos/shared';
import { vectorLiteral } from '../similarity/clip.ts';
import { searchWhere } from './search.ts';
import { visibleItems } from './visibility.ts';

/**
 * Flat lists of items (Inbox, Trash, an album, a folder; search adds to this), and the query
 * form of a selection: "everything in this list except these" (D4.3), resolved on the server.
 */
export type ListQuery =
  | { view: 'timeline' | 'inbox' | 'trash'; showRejected?: boolean }
  | { view: 'album'; albumId: string; showRejected?: boolean }
  | { view: 'folder'; folderId: string; showRejected?: boolean }
  | { view: 'search'; q: string; showRejected?: boolean };
export type ListView = ListQuery['view'];

const inAlbum = (albumId: string) =>
  sql`exists (select 1 from album_items ai where ai.item_id = ${items.id} and ai.album_id = ${albumId})`;
const inFolder = (folderId: string) =>
  sql`exists (select 1 from files f where f.item_id = ${items.id} and f.folder_id = ${folderId})`;

export function listWhere(q: ListQuery): SQL {
  switch (q.view) {
    case 'trash':
      return visibleItems({ view: 'trash' });
    case 'inbox':
      return and(visibleItems({ showRejected: q.showRejected }), sql`${items.inbox}`)!;
    case 'timeline':
      return visibleItems({ showRejected: q.showRejected });
    case 'album':
      return and(
        visibleItems({ showRejected: q.showRejected, includeTrashed: true }),
        inAlbum(q.albumId),
      )!;
    case 'folder':
      // An item with files in several folders appears in each of them (D5.2, D2.4).
      return and(visibleItems({ showRejected: q.showRejected }), inFolder(q.folderId))!;
    case 'search': {
      // Asking for `rejected` shows rejected items even with the switch off.
      const query = parseSearch(q.q);
      const showRejected = q.showRejected || wantsRejected(query);
      return and(visibleItems({ showRejected }), searchWhere(query))!;
    }
  }
}

/**
 * Text embeddings of a query's description chips (ADR-0016, D16.4), computed before the
 * query runs. A chip without one ranks by text match alone.
 */
export type Ranking = Map<string, number[]>;

/** The photo's image embedding (by its primary file's content). */
const embeddingOf = (itemId: SQL) => sql`(select e.embedding from files f
  join image_embeddings e on e.content_hash = f.content_hash
  where f.id = (select i2.primary_file_id from items i2 where i2.id = ${itemId}))`;
const ownEmbedding = sql`(select e.embedding from files f
  join image_embeddings e on e.content_hash = f.content_hash
  where f.id = ${items.primaryFileId})`;

/**
 * How well a photo matches a query's ranking chips (plan A12): per description chip,
 * 0.7 × image similarity + 0.3 × text match over what analysis says; per More like this
 * chip, image similarity to that photo. Null when the query has no ranking chips.
 */
export function rankScore(
  query: SearchQuery,
  ranking: Ranking = new Map(),
  /** The photo's embedding; a join's column is much faster than this per-row lookup. */
  own: SQL = ownEmbedding,
): SQL | null {
  const parts: SQL[] = [];
  for (const f of query.filters) {
    if (f.kind === 'shows') {
      const text = sql`word_similarity(${f.text.toLowerCase()}, ${items.analysisText})`;
      const v = ranking.get(f.text);
      parts.push(
        v
          ? sql`(0.7 * coalesce(1 - (${own} <=> ${vectorLiteral(v)}::halfvec), 0) + 0.3 * ${text})`
          : text,
      );
    } else if (f.kind === 'similar') {
      parts.push(sql`coalesce(1 - (${own} <=> ${embeddingOf(sql`${f.itemId}::uuid`)}), 0)`);
    }
  }
  return parts.length ? sql.join(parts, sql` + `) : null;
}

/**
 * A ranked search's page of item ids, best first (ADR-0016, D16.4, D16.5): embeddings are
 * joined in, not looked up per photo. Null when the query isn't ranked.
 */
export function rankedIds(
  q: ListQuery,
  ranking: Ranking | undefined,
  offset: number,
  limit: number,
): SQL | null {
  if (q.view !== 'search') return null;
  const query = parseSearch(q.q);
  if (!isRanked(query)) return null;
  return sql`
    select ${items.id} as id from ${items}
    left join files rf on rf.id = ${items.primaryFileId}
    left join image_embeddings re on re.content_hash = rf.content_hash
    where ${listWhere(q)}
    order by ${rankScore(query, ranking, sql`re.embedding`)} desc,
      ${items.effSortAt} desc nulls last, ${items.id} desc
    offset ${offset} limit ${limit}`;
}

/** Inbox in capture order (oldest first, D4.2); Trash most recently trashed first; albums custom. */
export function listOrder(q: ListQuery, ranking?: Ranking): SQL[] {
  if (q.view === 'search') {
    const query = parseSearch(q.q);
    if (isRanked(query)) {
      // "Best matches" (D16.4): by score, then the usual date order.
      return [
        sql`${rankScore(query, ranking)} desc`,
        sql`${items.effSortAt} desc nulls last`,
        sql`${items.id} desc`,
      ];
    }
  }
  switch (q.view) {
    case 'trash':
      return [sql`${items.trashedAt} desc`, sql`${items.id} desc`];
    case 'inbox':
      return [
        sql`${items.effLocalDate} asc nulls last`,
        sql`${items.effSortAt} asc nulls last`,
        sql`${items.id} asc`,
      ];
    case 'timeline':
    case 'search':
      return [
        sql`${items.effLocalDate} desc nulls last`,
        sql`${items.effSortAt} desc nulls last`,
        sql`${items.id} desc`,
      ];
    case 'album':
      return [
        sql`(select ai.position from album_items ai where ai.item_id = ${items.id} and ai.album_id = ${q.albumId}) collate "C"`,
        sql`${items.id}`,
      ];
    case 'folder':
      return [
        sql`(select min(f.path) from files f where f.item_id = ${items.id} and f.folder_id = ${q.folderId})`,
        sql`${items.id}`,
      ];
  }
}

export type Selection = { ids: string[] } | { query: ListQuery; exclude?: string[] };
