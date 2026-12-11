import { parseSearch, type SearchFilter, type SearchQuery } from '@photos/shared';
import { foldPlace } from './places.ts';
import { and, type SQL, sql } from 'drizzle-orm';
import { items } from '../db/schema.ts';

export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const contains = (s: string) => `%${escapeLike(s.toLowerCase())}%`;

/** The local day an item's date range ends on: the curated range end, or its own day. */
const localEnd = sql`(case when ${items.curDatePrecision} is not null and ${items.curRangeEnd} is not null
  then ${items.curRangeEnd}::date else ${items.effLocalDate} end)`;

function filterSql(f: SearchFilter): SQL {
  switch (f.kind) {
    case 'flag':
      switch (f.flag) {
        case 'fav':
          return sql`${items.favorite}`;
        case 'rejected':
          return sql`${items.rejected}`;
        case 'inbox':
          return sql`${items.inbox}`;
        case 'missing':
          return sql`${items.missing}`;
        case 'undated':
          return sql`${items.effLocalDate} is null`;
        case 'location':
          return sql`${items.effLat} is not null`;
      }
    // falls through (exhaustive above)
    case 'shows':
      // Ranks, doesn't narrow (lists.ts, rankScore).
      return sql`true`;
    case 'similar':
      // More like this never shows the photo itself (ADR-0016, D16.5).
      return sql`${items.id} <> ${f.itemId}::uuid`;
    case 'date': {
      // Approximate dates match when their range overlaps the filter's (D3.3).
      const parts = [sql`${items.effLocalDate} is not null`];
      if (f.to) parts.push(sql`${items.effLocalDate} <= ${f.to}::date`);
      if (f.from) parts.push(sql`${localEnd} >= ${f.from}::date`);
      return and(...parts)!;
    }
    case 'value': {
      const v = f.value.trim();
      switch (f.field) {
        case 'tag':
          // Curated tags, and suggested tags that aren't hidden (ADR-0015, D15.3).
          // One IN over a union, not two ORed EXISTS: the planner can hash it (2×100k bench).
          return sql`${items.id} in (
              select j.item_id from item_tags j join tags t on t.id = j.tag_id
              where lower(t.name) = ${v.toLowerCase()}
              union all
              select f.item_id from analysis_tags s join files f on f.content_hash = s.content_hash
              where f.role = 'primary' and s.tag = ${v.toLowerCase()} and s.hidden_at is null)`;
        case 'person':
          // Curated or recognized (ADR-0016, D16.2; plan A14).
          // The person's ids as a constant, so both halves of the view use their indexes.
          return sql`${items.id} in (select e.item_id from item_people_effective e
            where e.person_id = any(array(select id from people where lower(name) = ${v.toLowerCase()})))`;
        case 'album':
          return sql`exists (select 1 from album_items j join albums a on a.id = j.album_id
            where j.item_id = ${items.id} and lower(a.title) = ${v.toLowerCase()})`;
        case 'folder': {
          // A path ("2024/Japan", including its subfolders) or a folder name ("Japan").
          const path = v.replace(/^\/+|\/+$/g, '').toLowerCase();
          // Matching folders first, then their photos: one pass, not a probe per photo.
          return sql`${items.id} in (select f.item_id from folders fo join files f on f.folder_id = fo.id
            where lower(fo.path) = ${path} or lower(fo.path) like ${`${escapeLike(path)}/%`}
              or lower(fo.name) = ${path})`;
        }
        case 'camera':
          // Copied onto the item (refreshEffective), so no join over every library's metadata.
          return sql`${items.effCamera} like ${contains(v)}`;
        case 'place': {
          // City, region or country (accents ignored), or the place typed by hand
          // (ADR-0016, D16.3). Photos without a location match by analysis' place guess.
          const k = contains(foldPlace(v));
          return sql`(${items.effPlaceKey} like ${k}
            or (${items.effLat} is null and ${items.id} in (select f.item_id from analysis_results r
              join files f on f.content_hash = r.content_hash and f.role = 'primary'
              where r.status = 'done' and r.place_guess_key like ${k})))`;
        }
        case 'category':
          return sql`${items.analysisCategories} @> array[${v.toLowerCase()}]::text[]`;
      }
    }
  }
}

/** SQL for a parsed query's terms and filters (visibility is applied by the caller). */
export function searchWhere(q: SearchQuery): SQL {
  const parts: SQL[] = [sql`true`];
  for (const t of q.terms) {
    // Curated text, or what analysis says about the photo (ADR-0016, D16.4).
    const m = sql`(${items.searchText} like ${contains(t.value)} or ${items.analysisText} like ${contains(t.value)})`;
    parts.push(t.negate ? sql`not (${m})` : m);
  }
  for (const f of q.filters) {
    const m = sql`coalesce((${filterSql(f)}), false)`;
    parts.push(f.negate ? sql`not ${m}` : m);
  }
  return and(...parts)!;
}

export function parseAndBuild(q: string): { query: SearchQuery; where: SQL } {
  const query = parseSearch(q);
  return { query, where: searchWhere(query) };
}
