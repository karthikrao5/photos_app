import { sql } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';

/**
 * The library a dev script works on: `--library <id>`, or else the approved library with the
 * most items, with one of its admins. Looks across libraries, so it needs the table owner's
 * connection (DATABASE_ADMIN_URL), which row-level security doesn't limit.
 */
export async function pickLibrary(
  adminDb: Db,
  args: string[],
): Promise<{ id: string; name: string; adminAccountId: string | null }> {
  const i = args.indexOf('--library');
  const wanted = i >= 0 ? args[i + 1] : undefined;
  const rows = (
    await adminDb.execute<{ id: string; name: string; adminAccountId: string | null }>(sql`
      select l.id, l.name,
        (select m.account_id from memberships m
         where m.library_id = l.id and m.role = 'admin' order by m.joined_at limit 1) as "adminAccountId"
      from libraries l
      where l.status = 'approved' and (${wanted ?? null}::uuid is null or l.id = ${wanted ?? null}::uuid)
      order by (select count(*) from items i where i.library_id = l.id) desc, l.created_at
      limit 1`)
  ).rows;
  if (!rows[0]) {
    throw new Error(
      wanted
        ? `No approved library ${wanted}.`
        : 'No library yet: sign in, create a library and approve it (`pnpm --filter @photos/api cli libraries:approve <id>`).',
    );
  }
  return rows[0];
}
