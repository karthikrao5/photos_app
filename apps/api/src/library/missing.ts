import { sql } from 'drizzle-orm';
import { dropOrphanedAnalysis } from '../analysis/analyze.ts';
import { dropOrphanedFaces } from '../faces/faces.ts';
import type { Db } from '../db/client.ts';
import { editOperations } from '../db/schema.ts';

/** A backup older than this warns before forgetting, which can't be undone (D7.3). */
export const FORGET_BACKUP_MAX_AGE_HOURS = 26;

export class ForgetError extends Error {
  constructor(
    readonly code: 'not_missing' | 'count_mismatch' | 'nothing_to_forget',
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Does the item carry anything the owner curated? (Shown before forgetting.) */
const hasCurated = sql`(
  i.title is not null or i.caption is not null or i.favorite or i.rejected
  or i.cur_date_precision is not null or i.cur_time_zone is not null
  or i.cur_lat is not null or i.cur_place is not null
  or exists (select 1 from item_tags where item_id = i.id)
  or exists (select 1 from item_people where item_id = i.id)
  or exists (select 1 from album_items where item_id = i.id))`;

export interface MissingItem {
  id: string;
  hash: string | null;
  missingSince: string | null;
  paths: { path: string; missingSince: string | null }[];
  curated: {
    any: boolean;
    title: string | null;
    caption: string | null;
    favorite: boolean;
    rejected: boolean;
    trashed: boolean;
    dateEdited: boolean;
    locationEdited: boolean;
    tags: string[];
    people: string[];
    albums: string[];
  };
}

export type ForgetSelection = { ids: string[] } | { all: true };

/**
 * Missing items (D2.4): review them, and forget them — the only way curated metadata is ever
 * permanently deleted (D7.3).
 */
export function createMissingService(db: Db) {
  return {
    async list(offset: number, limit: number) {
      const [totals] = (
        await db.execute<{ total: number; curated: number }>(sql`
          select count(*)::int as total, count(*) filter (where ${hasCurated})::int as curated
          from items i where i.missing`)
      ).rows;
      const rows = await db.execute<{
        id: string;
        hash: string | null;
        missing_since: Date | null;
        paths: { path: string; missingSince: string | null }[];
        any: boolean;
        title: string | null;
        caption: string | null;
        favorite: boolean;
        rejected: boolean;
        trashed: boolean;
        date_edited: boolean;
        location_edited: boolean;
        tags: string[];
        people: string[];
        albums: string[];
      }>(sql`
        select i.id, pf.content_hash as hash,
          (select max(missing_since) from files where item_id = i.id) as missing_since,
          (select coalesce(jsonb_agg(jsonb_build_object('path', f.path, 'missingSince', f.missing_since) order by f.path), '[]')
             from files f where f.item_id = i.id) as paths,
          ${hasCurated} as any,
          i.title, i.caption, i.favorite, i.rejected, i.trashed_at is not null as trashed,
          i.cur_date_precision is not null as date_edited,
          (i.cur_lat is not null or i.cur_place is not null) as location_edited,
          array(select t.name from item_tags j join tags t on t.id = j.tag_id where j.item_id = i.id order by lower(t.name)) as tags,
          array(select p.name from item_people j join people p on p.id = j.person_id where j.item_id = i.id order by lower(p.name)) as people,
          array(select a.title from album_items j join albums a on a.id = j.album_id where j.item_id = i.id order by lower(a.title)) as albums
        from items i left join files pf on pf.id = i.primary_file_id
        where i.missing
        order by missing_since desc nulls last, i.id
        offset ${offset} limit ${limit}`);
      const backup = await this.backupAge();
      return {
        total: totals?.total ?? 0,
        curatedTotal: totals?.curated ?? 0,
        ...backup,
        items: rows.rows.map((r): MissingItem => ({
          id: r.id,
          hash: r.hash,
          missingSince: r.missing_since ? new Date(r.missing_since).toISOString() : null,
          paths: r.paths.map((p) => ({
            path: p.path,
            missingSince: p.missingSince ? new Date(p.missingSince).toISOString() : null,
          })),
          curated: {
            any: r.any,
            title: r.title,
            caption: r.caption,
            favorite: r.favorite,
            rejected: r.rejected,
            trashed: r.trashed,
            dateEdited: r.date_edited,
            locationEdited: r.location_edited,
            tags: r.tags,
            people: r.people,
            albums: r.albums,
          },
        })),
      };
    },

    async backupAge() {
      const [r] = (
        await db.execute<{ at: Date | null }>(
          sql`select max(finished_at) as at from backup_runs where status = 'succeeded'`,
        )
      ).rows;
      const at = r?.at ? new Date(r.at) : null;
      const hours = at ? (Date.now() - at.getTime()) / 3_600_000 : null;
      return {
        lastBackupAt: at?.toISOString() ?? null,
        backupWarning: hours === null || hours > FORGET_BACKUP_MAX_AGE_HOURS,
      };
    },

    /**
     * Permanently deletes missing items with everything attached to them: files, tags and people
     * links, album memberships and history. Refuses items that aren't missing. `expectedCount`
     * must match, so a confirmation can't apply to a different set than the owner saw.
     */
    async forget(selection: ForgetSelection, expectedCount: number) {
      return db.transaction(async (tx) => {
        let ids: string[];
        if ('all' in selection) {
          ids = (
            await tx.execute<{ id: string }>(sql`select id from items where missing for update`)
          ).rows.map((r) => r.id);
        } else {
          ids = [...new Set(selection.ids)];
          const rows = (
            await tx.execute<{ id: string; missing: boolean }>(sql`
              select id, missing from items where id = any(${`{${ids.join(',')}}`}::uuid[]) for update`)
          ).rows;
          const notMissing = ids.filter((id) => !rows.find((r) => r.id === id)?.missing);
          if (notMissing.length) {
            throw new ForgetError(
              'not_missing',
              'Only missing items can be forgotten. Some of these are on the drive (or gone already).',
              { ids: notMissing },
            );
          }
        }
        if (ids.length === 0)
          throw new ForgetError('nothing_to_forget', 'There is nothing to forget.');
        if (ids.length !== expectedCount) {
          throw new ForgetError(
            'count_mismatch',
            `The missing items changed: ${ids.length.toLocaleString()} would be forgotten, not ${expectedCount.toLocaleString()}. Review and try again.`,
            { count: ids.length },
          );
        }
        const idArray = `{${ids.join(',')}}`;
        const [c] = (
          await tx.execute<{ curated: number }>(sql`
            select count(*) filter (where ${hasCurated})::int as curated
            from items i where i.id = any(${idArray}::uuid[])`)
        ).rows;
        // Cascades to files, file events, tags/people links, album memberships and history.
        await tx.execute(sql`delete from items where id = any(${idArray}::uuid[])`);
        // Analysis results of contents no file has any more (ADR-0015, D15.4).
        await dropOrphanedAnalysis(tx);
        await dropOrphanedFaces(tx);
        const n = ids.length;
        const [op] = await tx
          .insert(editOperations)
          .values({
            kind: 'forget',
            summary: `Forgot ${n.toLocaleString()} missing item${n === 1 ? '' : 's'} (${(c?.curated ?? 0).toLocaleString()} with curated data)`,
            itemCount: n,
          })
          .returning({ id: editOperations.id });
        return { forgotten: n, curated: c?.curated ?? 0, operationId: op!.id };
      });
    },
  };
}

export type MissingService = ReturnType<typeof createMissingService>;

export interface DuplicateGroup {
  hash: string;
  size: number;
  count: number;
  wasted: number;
  files: { path: string; folder: string; itemId: string; role: 'primary' | 'duplicate' }[];
}

export type DuplicateSort = 'wasted' | 'count' | 'path';

/** Content found at more than one present path (D2.5), across items and roles. Read-only. */
export function createDuplicatesService(db: Db) {
  const groups = async (sort: DuplicateSort, offset: number, limit: number | null) => {
    const order =
      sort === 'count'
        ? sql`count desc, wasted desc, hash`
        : sort === 'path'
          ? sql`first_path, hash`
          : sql`wasted desc, count desc, hash`;
    const rows = await db.execute<{
      hash: string;
      size: number;
      count: number;
      wasted: number;
      files: DuplicateGroup['files'];
    }>(sql`
      with g as (
        select f.content_hash as hash, max(f.size)::bigint as size, count(*)::int as count,
          (max(f.size) * (count(*) - 1))::bigint as wasted, min(f.path) as first_path,
          jsonb_agg(jsonb_build_object(
            'path', f.path, 'folder', coalesce(fo.path, ''), 'itemId', f.item_id, 'role', f.role
          ) order by f.path) as files
        from files f left join folders fo on fo.id = f.folder_id
        where f.missing_since is null
        group by f.content_hash
        having count(*) > 1
      )
      select hash, size, count, wasted, files from g
      order by ${order}
      offset ${offset} ${limit === null ? sql`` : sql`limit ${limit}`}`);
    return rows.rows.map((r) => ({ ...r, size: Number(r.size), wasted: Number(r.wasted) }));
  };

  return {
    async list(sort: DuplicateSort, offset: number, limit: number) {
      const [t] = (
        await db.execute<{ groups: number; files: number; wasted: number }>(sql`
          select count(*)::int as groups, coalesce(sum(n), 0)::int as files, coalesce(sum(w), 0)::bigint as wasted
          from (select count(*) as n, max(size) * (count(*) - 1) as w
                from files where missing_since is null group by content_hash having count(*) > 1) g`)
      ).rows;
      return {
        groups: t?.groups ?? 0,
        files: t?.files ?? 0,
        wasted: Number(t?.wasted ?? 0),
        items: await groups(sort, offset, limit),
      };
    },
    /** Every group, for the downloadable list. */
    all: (sort: DuplicateSort) => groups(sort, 0, null),
  };
}

export type DuplicatesService = ReturnType<typeof createDuplicatesService>;
