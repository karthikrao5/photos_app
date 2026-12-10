import { sql } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';

/**
 * The library a dev script works on: `--library <id>`, or else the approved library with the
 * most items. Reads the installation-wide libraries table, so call it on a connection that
 * isn't scoped yet.
 */
export async function pickLibrary(db: Db, args: string[]): Promise<{ id: string; name: string }> {
  const i = args.indexOf('--library');
  const wanted = i >= 0 ? args[i + 1] : undefined;
  const rows = (
    await db.execute<{ id: string; name: string }>(sql`
      select l.id, l.name from libraries l
      where l.status = 'approved' and (${wanted ?? null}::uuid is null or l.id = ${wanted ?? null}::uuid)
      order by (select count(*) from items i where i.library_id = l.id) desc, l.created_at
      limit 1`)
  ).rows;
  if (!rows[0]) {
    throw new Error(
      wanted
        ? `No approved library ${wanted}.`
        : 'No library yet: sign in to the app once (first-run setup creates one).',
    );
  }
  return rows[0];
}
