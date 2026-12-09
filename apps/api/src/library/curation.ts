import { escapeLike } from './search.ts';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type { CurationApi } from '../routes/edits.ts';
import { createEditService } from './edits.ts';
import { getSettings, updateSettings } from './settings.ts';

export function createCurationApi(db: Db, envTz: string): CurationApi {
  return {
    edits: createEditService(db, envTz),
    async suggest(kind, prefix, limit) {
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
      const table = kind === 'tags' ? 'tags' : 'people';
      const join =
        kind === 'tags' ? 'item_tags j on j.tag_id = t.id' : 'item_people j on j.person_id = t.id';
      const rows = await db.execute<{ id: string; name: string; count: number }>(sql`
        select t.id, t.name, count(j.item_id)::int as count
        from ${sql.raw(table)} t left join ${sql.raw(join)}
        where lower(t.name) like ${`${escapeLike(prefix.trim().toLowerCase())}%`}
        group by t.id
        order by count(j.item_id) desc, lower(t.name)
        limit ${limit}`);
      return rows.rows;
    },
    getSettings: () => getSettings(db, envTz),
    updateSettings: (patch) => updateSettings(db, envTz, patch),
  };
}
