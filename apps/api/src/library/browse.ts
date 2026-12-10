import type { ReadStream } from 'node:fs';
import { createReadStream } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import type { CuratedValues, GridItem, ItemDetail, TimelineIndex } from '@photos/shared';
import { and, asc, desc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { parallel } from '../db/scope.ts';
import {
  derivatives,
  extractedMetadata,
  fileEvents,
  files,
  itemPeople,
  items,
  itemTags,
  people,
  tags,
} from '../db/schema.ts';
import { resolveZone } from './dates.ts';
import { COLUMN_FIELDS } from './edits.ts';
import { derivedPath, fileExists, openImage } from './derive.ts';
import type { Source } from './source.ts';
import { type ListQuery, listOrder, listWhere } from './lists.ts';
import { type VisibilityOptions, visibleItems } from './visibility.ts';

export type OriginalResult =
  | { ok: true; rel: string; size: number; format: 'jpeg' | 'png' | 'heic'; hash: string }
  | { ok: false; reason: 'not_found' | 'file_missing' | 'source_unavailable' };

export interface BrowseApi {
  timelineIndex(opts: VisibilityOptions): Promise<TimelineIndex>;
  /** All items on days from `from` back to `to` (inclusive, newest first). */
  timelineDays(from: string, to: string, opts: VisibilityOptions): Promise<GridItem[]>;
  undated(offset: number, limit: number, opts: VisibilityOptions): Promise<GridItem[]>;
  item(id: string): Promise<ItemDetail | null>;
  /** Absolute path of a generated image, or its status if not ready. */
  derivative(
    hash: string,
    kind: 'thumb' | 'preview',
  ): Promise<{ path: string } | { status: 'pending' | 'failed' | 'unknown' }>;
  original(itemId: string): Promise<OriginalResult>;
  openOriginal(rel: string, range?: { start: number; end: number }): ReadStream;
  /** Full-size JPEG for formats browsers can't show (HEIC), generated on first request. */
  fullJpeg(hash: string, file: { path: string; format: string }): Promise<string>;
  openDerived(absPath: string, range?: { start: number; end: number }): ReadStream;
  /** A flat list (Inbox, Trash, …) in its own order. */
  list(q: ListQuery, offset: number, limit: number): Promise<{ items: GridItem[]; total: number }>;
  counts(): Promise<{ inbox: number; trash: number; rejected: number; missing: number }>;
  /** Paths of trashed items' files for the owner to delete; marks them emptied (D4.6). */
  emptyTrash(): Promise<{ paths: string[]; items: number }>;
}

/** Timeline order (D5.3): local day, then moment within the day; undated last. */
const timelineOrder = [
  sql`${items.effLocalDate} desc nulls last`,
  sql`${items.effSortAt} desc nulls last`,
  desc(items.id),
];

export function createBrowseApi(
  db: Db,
  source: Source,
  /** The current library's folder for generated files. */
  dataDirFor: () => string,
  defaultZone: () => Promise<string> = async () => 'UTC',
): BrowseApi {
  const gridSelect = {
    id: items.id,
    hash: files.contentHash,
    thumbStatus: derivatives.status,
    width: derivatives.width,
    height: derivatives.height,
    localDate: items.effLocalDate,
    sortAt: items.effSortAt,
    precision: items.effDatePrecision,
    label: items.effDateLabel,
    missing: items.missing,
    inbox: items.inbox,
    favorite: items.favorite,
    rejected: items.rejected,
    trashEmptiedAt: items.trashEmptiedAt,
    trashedAt: items.trashedAt,
  };
  const gridBase = () =>
    db
      .select(gridSelect)
      .from(items)
      .leftJoin(files, eq(files.id, items.primaryFileId))
      .leftJoin(
        derivatives,
        and(
          eq(derivatives.libraryId, files.libraryId),
          eq(derivatives.contentHash, files.contentHash),
          eq(derivatives.kind, 'thumb'),
        ),
      );
  type Row = Awaited<ReturnType<ReturnType<typeof gridBase>['execute']>>[number];
  const toGrid = (r: Row): GridItem => ({
    id: r.id,
    hash: r.hash,
    thumbReady: r.thumbStatus === 'ready',
    width: r.width,
    height: r.height,
    localDate: r.localDate,
    sortAt: r.sortAt?.toISOString() ?? null,
    precision: r.precision,
    label: r.label,
    missing: r.missing,
    inbox: r.inbox,
    favorite: r.favorite,
    rejected: r.rejected,
    trashEmptied: r.trashEmptiedAt !== null,
    trashed: r.trashedAt !== null,
  });

  return {
    async timelineIndex(opts) {
      const rows = await db
        .select({ day: items.effLocalDate, n: sql<number>`count(*)::int` })
        .from(items)
        .where(visibleItems(opts))
        .groupBy(items.effLocalDate)
        .orderBy(sql`${items.effLocalDate} desc nulls last`);
      let undated = 0;
      const days: { day: string; count: number }[] = [];
      for (const r of rows) {
        if (r.day === null) undated = r.n;
        else days.push({ day: r.day, count: r.n });
      }
      return { days, undated, total: days.reduce((a, d) => a + d.count, undated) };
    },

    async timelineDays(from, to, opts) {
      const rows = await gridBase()
        .where(and(visibleItems(opts), sql`${items.effLocalDate} between ${to} and ${from}`))
        .orderBy(...timelineOrder)
        .limit(10_000);
      return rows.map(toGrid);
    },

    async undated(offset, limit, opts) {
      const rows = await gridBase()
        .where(and(visibleItems(opts), isNull(items.effLocalDate)))
        .orderBy(desc(items.createdAt), desc(items.id))
        .offset(offset)
        .limit(limit);
      return rows.map(toGrid);
    },

    async item(id) {
      const [it] = await db.select().from(items).where(eq(items.id, id));
      if (!it) return null;
      const fileRows = await db
        .select()
        .from(files)
        .where(eq(files.itemId, id))
        .orderBy(asc(files.role), asc(files.path));
      const primary = fileRows.find((f) => f.id === it.primaryFileId) ?? fileRows[0];
      const [ex] = primary
        ? await db.select().from(extractedMetadata).where(eq(extractedMetadata.fileId, primary.id))
        : [];
      const [preview] = primary
        ? await db
            .select({ status: derivatives.status })
            .from(derivatives)
            .where(
              and(
                eq(derivatives.contentHash, primary.contentHash),
                eq(derivatives.kind, 'preview'),
              ),
            )
        : [];
      const tagRows = await db
        .select({ id: tags.id, name: tags.name })
        .from(itemTags)
        .innerJoin(tags, eq(tags.id, itemTags.tagId))
        .where(eq(itemTags.itemId, id))
        .orderBy(asc(sql`lower(${tags.name})`));
      const personRows = await db
        .select({ id: people.id, name: people.name })
        .from(itemPeople)
        .innerJoin(people, eq(people.id, itemPeople.personId))
        .where(eq(itemPeople.itemId, id))
        .orderBy(asc(sql`lower(${people.name})`));
      const zone = resolveZone(it.curTimeZone, ex?.takenOffsetMinutes ?? null, await defaultZone());
      const events = await db
        .select()
        .from(fileEvents)
        .where(eq(fileEvents.itemId, id))
        .orderBy(desc(fileEvents.at))
        .limit(50);
      return {
        id: it.id,
        hash: primary?.contentHash ?? null,
        previewReady: preview?.status === 'ready',
        inbox: it.inbox,
        missing: it.missing,
        reviewedAt: it.reviewedAt?.toISOString() ?? null,
        trashedAt: it.trashedAt?.toISOString() ?? null,
        createdAt: it.createdAt.toISOString(),
        curated: {
          title: it.title,
          caption: it.caption,
          favorite: it.favorite,
          rejected: it.rejected,
          tags: tagRows,
          people: personRows,
          date: COLUMN_FIELDS.date!.read(it) as CuratedValues['date'],
          timeZone: it.curTimeZone,
          location: COLUMN_FIELDS.location!.read(it) as CuratedValues['location'],
        },
        effective: {
          timeZone: zone.name,
          sortAt: it.effSortAt?.toISOString() ?? null,
          localDate: it.effLocalDate,
          precision: it.effDatePrecision,
          label: it.effDateLabel,
          lat: it.effLat,
          lon: it.effLon,
          place: it.effPlace,
        },
        extracted: ex
          ? {
              takenLocal: ex.takenLocal,
              takenOffsetMinutes: ex.takenOffsetMinutes,
              lat: ex.lat,
              lon: ex.lon,
              make: ex.make,
              model: ex.model,
              lens: ex.lens,
              width: ex.width,
              height: ex.height,
              orientation: ex.orientation,
              raw: (ex.raw ?? {}) as Record<string, unknown>,
            }
          : null,
        files: fileRows.map((f) => ({
          id: f.id,
          path: f.path,
          role: f.role,
          format: f.format,
          size: f.size,
          missingSince: f.missingSince?.toISOString() ?? null,
        })),
        events: events.map((e) => ({
          kind: e.kind,
          at: e.at.toISOString(),
          details: (e.details ?? {}) as Record<string, unknown>,
        })),
      };
    },

    async derivative(hash, kind) {
      const [row] = await db
        .select({ status: derivatives.status })
        .from(derivatives)
        .where(and(eq(derivatives.contentHash, hash), eq(derivatives.kind, kind)));
      if (!row) return { status: 'unknown' };
      if (row.status !== 'ready') return { status: row.status };
      const p = derivedPath(dataDirFor(), hash, kind);
      return (await fileExists(p)) ? { path: p } : { status: 'pending' };
    },

    async original(itemId) {
      const [row] = await db
        .select({
          path: files.path,
          size: files.size,
          format: files.format,
          hash: files.contentHash,
          missing: files.missingSince,
        })
        .from(items)
        .innerJoin(files, eq(files.id, items.primaryFileId))
        .where(eq(items.id, itemId));
      if (!row) return { ok: false, reason: 'not_found' };
      if (row.missing) return { ok: false, reason: 'file_missing' };
      try {
        const st = await source.stat(row.path);
        return { ok: true, rel: row.path, size: st.size, format: row.format, hash: row.hash };
      } catch {
        return {
          ok: false,
          reason: (await source.isAvailable()) ? 'file_missing' : 'source_unavailable',
        };
      }
    },

    openOriginal: (rel, range) => source.openRead(rel, range),

    async fullJpeg(hash, file) {
      const out = derivedPath(dataDirFor(), hash, 'full');
      if (await fileExists(out)) return out;
      const opened = await openImage(source, file, dataDirFor());
      try {
        await mkdir(path.dirname(out), { recursive: true });
        const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
        const info = await opened.image.jpeg({ quality: 90 }).toFile(tmp);
        await rename(tmp, out);
        await db
          .insert(derivatives)
          .values({
            contentHash: hash,
            kind: 'full',
            status: 'ready',
            width: info.width,
            height: info.height,
            bytes: info.size,
          })
          .onConflictDoNothing();
        return out;
      } finally {
        await opened.cleanup();
      }
    },

    openDerived: (absPath, range) => createReadStream(absPath, range),

    async list(q, offset, limit) {
      const where = listWhere(q);
      const [rows, [count]] = await parallel(
        () =>
          gridBase()
            .where(where)
            .orderBy(...listOrder(q))
            .offset(offset)
            .limit(limit),
        () =>
          db
            .select({ n: sql<number>`count(*)::int` })
            .from(items)
            .where(where),
      );
      return { items: rows.map(toGrid), total: count?.n ?? 0 };
    },

    async counts() {
      // Separate counts, each answered by its own partial index (schema.ts), not one full scan.
      const n = (where: SQL) => sql<number>`(select count(*)::int from items where ${where})`;
      const [r] = await db
        .execute<{ inbox: number; trash: number; rejected: number; missing: number }>(
          sql`
        select ${n(listWhere({ view: 'inbox' }))} as inbox,
          ${n(listWhere({ view: 'trash' }))} as trash,
          ${n(sql`${items.rejected} and ${items.trashedAt} is null`)} as rejected,
          ${n(sql`${items.missing}`)} as missing`,
        )
        .then((x) => x.rows);
      return r ?? { inbox: 0, trash: 0, rejected: 0, missing: 0 };
    },

    async emptyTrash() {
      return db.transaction(async (tx) => {
        const rows = await tx.execute<{ path: string }>(sql`
          select f.path from files f join items i on i.id = f.item_id
          where i.trashed_at is not null and f.missing_since is null
          order by f.path`);
        const marked = await tx.execute(sql`
          update items i set trash_emptied_at = now(), updated_at = now()
          where i.trashed_at is not null and i.trash_emptied_at is null
            and exists (select 1 from files f where f.item_id = i.id and f.missing_since is null)`);
        return { paths: rows.rows.map((r) => r.path), items: marked.rowCount ?? 0 };
      });
    },
  };
}
