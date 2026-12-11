import { escapeLike } from './search.ts';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { ANALYSIS_CATEGORIES } from '../db/schema.ts';
import type { CurationApi } from '../routes/edits.ts';
import { createEditService } from './edits.ts';
import { foldPlace } from './places.ts';
import { getSettings, updateSettings } from './settings.ts';

export function createCurationApi(db: Db, envTz: string): CurationApi {
  return {
    edits: createEditService(db, envTz),
    async suggest(kind, prefix, limit) {
      const p = prefix.trim().toLowerCase();
      if (kind === 'categories') {
        // The fixed list (ADR-0015, D15.2), with how many photos have each.
        const rows = await db.execute<{ name: string; count: number }>(sql`
          select c.name, count(i.id)::int as count
          from unnest(${`{${ANALYSIS_CATEGORIES.join(',')}}`}::text[]) as c(name)
          left join items i on i.analysis_categories @> array[lower(c.name)]
          where lower(c.name) like ${`${escapeLike(p)}%`}
          group by c.name
          order by count(i.id) desc, c.name
          limit ${limit}`);
        return rows.rows.map((r) => ({ id: r.name, ...r }));
      }
      if (kind === 'places') {
        // Cities, regions and countries of this library's photos (ADR-0016, D16.4).
        const rows = await db.execute<{ name: string; count: number }>(sql`
          select x.name, count(*)::int as count
          from items i, unnest(array[i.eff_city, i.eff_region, i.eff_country]) as x(name)
          where x.name is not null and fold_place(x.name) like ${`${escapeLike(foldPlace(p))}%`}
          group by x.name
          order by count(*) desc, x.name
          limit ${limit}`);
        return rows.rows.map((r) => ({ id: r.name, ...r }));
      }
      if (kind === 'tags') {
        // Curated tags first, then suggested ones that no curated tag has the name of.
        const rows = await db.execute<{
          id: string;
          name: string;
          count: number;
          suggested: boolean;
        }>(sql`
          (select t.id::text as id, t.name, count(j.item_id)::int as count, false as suggested
           from tags t left join item_tags j on j.tag_id = t.id
           where lower(t.name) like ${`${escapeLike(p)}%`}
           group by t.id)
          union all
          (select 'suggested:' || s.tag, s.tag, count(distinct f.item_id)::int, true
           from analysis_tags s join files f on f.content_hash = s.content_hash and f.role = 'primary'
           where s.tag like ${`${escapeLike(p)}%`} and s.hidden_at is null
             and not exists (select 1 from tags t where lower(t.name) = s.tag)
           group by s.tag)
          order by suggested, count desc, name
          limit ${limit}`);
        return rows.rows;
      }
      if (kind === 'albums') {
        const rows = await db.execute<{ id: string; name: string; count: number }>(sql`
          select a.id, a.title as name, count(j.item_id)::int as count
          from albums a left join album_items j on j.album_id = a.id
          where lower(a.title) like ${`%${escapeLike(prefix.trim().toLowerCase())}%`}
          group by a.id
          order by (lower(a.title) like ${`${escapeLike(prefix.trim().toLowerCase())}%`}) desc,
            a.updated_at desc
          limit ${limit}`);
        return rows.rows;
      }
      const rows = await db.execute<{ id: string; name: string; count: number }>(sql`
        select t.id, t.name, count(distinct j.item_id)::int as count
        from people t left join item_people_effective j on j.person_id = t.id
        where lower(t.name) like ${`${escapeLike(prefix.trim().toLowerCase())}%`}
        group by t.id
        order by count(distinct j.item_id) desc, lower(t.name)
        limit ${limit}`);
      return rows.rows;
    },
    getSettings: () => getSettings(db, envTz),
    updateSettings: (patch) => updateSettings(db, envTz, patch),
  };
}
