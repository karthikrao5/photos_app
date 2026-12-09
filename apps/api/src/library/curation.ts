import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type { CurationApi } from '../routes/edits.ts';
import { createEditService } from './edits.ts';
import { getSettings, updateSettings } from './settings.ts';

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function createCurationApi(db: Db, envTz: string): CurationApi {
  return {
    edits: createEditService(db, envTz),
    async suggest(kind, prefix, limit) {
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
