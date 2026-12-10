import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { albums, folders } from '../db/schema.ts';
import { refreshAlbumSearchText, refreshSearchText } from './search-index.ts';

export interface AlbumSummary {
  id: string;
  title: string;
  description: string | null;
  count: number;
  coverItemId: string | null;
  coverHash: string | null;
  updatedAt: string;
}

/**
 * Albums (D5.1). Album metadata lives here; membership changes go through the edit service so
 * they're recorded and undoable. Counts and covers ignore trashed and rejected members.
 */
export function createAlbumsService(
  db: Db,
  opts: {
    /** Reindex an album's members for search after a rename (a background job in production). */
    reindexAlbum?: (albumId: string) => Promise<unknown>;
  } = {},
) {
  const reindexAlbum =
    opts.reindexAlbum ?? ((albumId: string) => refreshAlbumSearchText(db, albumId));
  const summaries = async (where = sql`true`): Promise<AlbumSummary[]> => {
    const rows = await db.execute<{
      id: string;
      title: string;
      description: string | null;
      count: number;
      cover_item_id: string | null;
      cover_hash: string | null;
      updated_at: Date;
    }>(sql`
      select a.id, a.title, a.description, a.updated_at,
        (select count(*)::int from album_items ai join items i on i.id = ai.item_id
          where ai.album_id = a.id and i.trashed_at is null and not i.rejected) as count,
        cov.item_id as cover_item_id, cov.hash as cover_hash
      from albums a
      left join lateral (
        select i.id as item_id, f.content_hash as hash
        from album_items ai join items i on i.id = ai.item_id
        left join files f on f.id = i.primary_file_id
        where ai.album_id = a.id and i.trashed_at is null and not i.rejected
        order by (i.id = a.cover_item_id) desc, ai.position collate "C"
        limit 1
      ) cov on true
      where ${where}
      order by a.updated_at desc`);
    return rows.rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      count: r.count,
      coverItemId: r.cover_item_id,
      coverHash: r.cover_hash,
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  };

  const clean = (s: string | null | undefined, max: number) => {
    const t = s?.trim() ?? '';
    if (t.length > max) throw new Error('too_long');
    return t || null;
  };

  return {
    list: () => summaries(),
    get: async (id: string) => (await summaries(sql`a.id = ${id}`))[0] ?? null,
    async create(input: { title: string; description?: string | null }) {
      const title = clean(input.title, 200);
      if (!title) throw new Error('title_required');
      const [row] = await db
        .insert(albums)
        .values({ title, description: clean(input.description, 5000) })
        .returning({ id: albums.id });
      return (await summaries(sql`a.id = ${row!.id}`))[0]!;
    },
    async update(
      id: string,
      patch: { title?: string; description?: string | null; coverItemId?: string | null },
    ) {
      const set: Partial<typeof albums.$inferInsert> = { updatedAt: new Date() };
      if (patch.title !== undefined) {
        const t = clean(patch.title, 200);
        if (!t) throw new Error('title_required');
        set.title = t;
      }
      if (patch.description !== undefined) set.description = clean(patch.description, 5000);
      if (patch.coverItemId !== undefined) {
        if (patch.coverItemId !== null) {
          const member = await db.execute(
            sql`select 1 from album_items where album_id = ${id} and item_id = ${patch.coverItemId}`,
          );
          if (member.rows.length === 0) throw new Error('not_member');
        }
        set.coverItemId = patch.coverItemId;
      }
      const [before] = await db
        .select({ title: albums.title })
        .from(albums)
        .where(eq(albums.id, id));
      if (!before) return null;
      await db.update(albums).set(set).where(eq(albums.id, id));
      if (set.title !== undefined && set.title !== before.title) await reindexAlbum(id);
      return (await summaries(sql`a.id = ${id}`))[0]!;
    },
    async remove(id: string) {
      return db.transaction(async (tx) => {
        const members = await tx.execute<{ item_id: string }>(
          sql`select item_id from album_items where album_id = ${id}`,
        );
        const r = await tx.delete(albums).where(eq(albums.id, id)).returning({ id: albums.id });
        await refreshSearchText(
          tx,
          members.rows.map((m) => m.item_id),
        );
        return r.length > 0;
      });
    },
  };
}

export interface FolderSummary {
  id: string;
  name: string;
  path: string;
  itemCount: number;
  folderCount: number;
}

/**
 * The read-only Folders view (D5.2, ADR-0012 D12.1): each source is a top-level folder ("Uploads"
 * and the library's indexed folder, as of its last scan), with its real folder names below.
 */
export function createFoldersService(db: Db) {
  const summaries = async (
    where: ReturnType<typeof sql>,
  ): Promise<(FolderSummary & { sourceId: string })[]> => {
    const rows = await db.execute<{
      id: string;
      source_id: string;
      name: string;
      path: string;
      item_count: number;
      folder_count: number;
    }>(sql`
      select fo.id, fo.source_id, case when fo.path = '' then s.name else fo.name end as name,
        fo.path,
        (select count(distinct f.item_id)::int from files f join items i on i.id = f.item_id
          where f.folder_id = fo.id and i.trashed_at is null and not i.rejected) as item_count,
        (select count(*)::int from folders c where c.parent_id = fo.id) as folder_count
      from folders fo join sources s on s.id = fo.source_id
      where fo.library_id = current_setting('app.library_id')::uuid and ${where}
      order by s.kind desc, lower(fo.name), fo.name`);
    return rows.rows.map((r) => ({
      id: r.id,
      sourceId: r.source_id,
      name: r.name,
      path: r.path,
      itemCount: r.item_count,
      folderCount: r.folder_count,
    }));
  };
  const strip = ({ sourceId: _s, ...f }: FolderSummary & { sourceId: string }) => f;
  const TOP = { id: '', name: 'Folders', path: '' };

  return {
    /** A folder with its ancestors and child folders; the top level (no id) lists the sources. */
    async get(id?: string) {
      if (!id) {
        const roots = (await summaries(sql`fo.path = ''`)).map(strip);
        if (!roots.length) return null;
        return {
          folder: { ...TOP, itemCount: 0, folderCount: roots.length },
          ancestors: [],
          children: roots,
        };
      }
      const [folder] = await summaries(sql`fo.id = ${id}`);
      if (!folder) return null;
      const parts = folder.path ? folder.path.split('/') : [];
      const ancestorPaths = folder.path
        ? [''].concat(parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/')))
        : [];
      const ancestors = ancestorPaths.length
        ? (
            await summaries(
              sql`fo.source_id = ${folder.sourceId} and fo.path in ${sql`(${sql.join(
                ancestorPaths.map((p) => sql`${p}`),
                sql`, `,
              )})`}`,
            )
          )
            .sort((a, b) => a.path.length - b.path.length)
            .map(({ id, name, path }) => ({ id, name, path }))
        : [];
      const children = (await summaries(sql`fo.parent_id = ${folder.id}`)).map(strip);
      return { folder: strip(folder), ancestors: [TOP, ...ancestors], children };
    },
  };
}
