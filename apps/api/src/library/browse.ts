import { facesOf } from '../faces/faces.ts';
import type { Readable } from 'node:stream';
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
import type { BlobStore } from '../storage/blob-store.ts';
import { derivedKey, openImage } from './derive.ts';
import type { FileRef, Originals } from './originals.ts';
import { parseSearch } from '@photos/shared';
import { type ListQuery, listOrder, listWhere, type Ranking, rankedIds } from './lists.ts';
import type { TextEmbedder } from '../similarity/clip.ts';
import { type VisibilityOptions, visibleItems } from './visibility.ts';
import { suggestionsFor } from './suggestions.ts';

export type OriginalResult =
  | { ok: true; file: FileRef; size: number; format: 'jpeg' | 'png' | 'heic'; hash: string }
  | { ok: false; reason: 'not_found' | 'file_missing' | 'source_unavailable' };

/** A stored object to send. */
export interface StoredObject {
  key: string;
  size: number;
}

export interface BrowseApi {
  timelineIndex(opts: VisibilityOptions): Promise<TimelineIndex>;
  /** All items on days from `from` back to `to` (inclusive, newest first). */
  timelineDays(from: string, to: string, opts: VisibilityOptions): Promise<GridItem[]>;
  undated(offset: number, limit: number, opts: VisibilityOptions): Promise<GridItem[]>;
  item(id: string): Promise<ItemDetail | null>;
  /** A generated image in object storage, or its status if not ready. */
  derivative(
    hash: string,
    kind: 'thumb' | 'preview',
  ): Promise<StoredObject | { status: 'pending' | 'failed' | 'unknown' }>;
  original(itemId: string): Promise<OriginalResult>;
  openOriginal(file: FileRef, range?: { start: number; end: number }): Promise<Readable>;
  /** Full-size JPEG for formats browsers can't show (HEIC), generated on first request. */
  fullJpeg(file: FileRef): Promise<StoredObject>;
  openDerived(key: string, range?: { start: number; end: number }): Promise<Readable>;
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
  originals: Originals,
  blob: BlobStore,
  defaultZone: () => Promise<string> = async () => 'UTC',
  /** For description chips (ADR-0016, D16.4); without it they rank by text match alone. */
  text?: TextEmbedder,
): BrowseApi {
  /** Embeds a search's description chips; a failure leaves the chip to text match. */
  async function ranking(q: ListQuery): Promise<Ranking | undefined> {
    if (q.view !== 'search' || !text) return undefined;
    const chips = parseSearch(q.q).filters.flatMap((f) => (f.kind === 'shows' ? [f.text] : []));
    if (!chips.length) return undefined;
    const r: Ranking = new Map();
    await Promise.all(
      chips.map(async (c) => {
        try {
          r.set(c, await text.embedText(c));
        } catch {
          // The model files are missing or broken: rank by text alone.
        }
      }),
    );
    return r;
  }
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
      const suggestions = primary ? await suggestionsFor(db, primary.contentHash) : null;
      const faceRows = primary ? await facesOf(db, primary.contentHash) : [];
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
          city: it.effCity,
          region: it.effRegion,
          country: it.effCountry,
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
        suggestions,
        faces: faceRows.map((f) => ({
          id: f.id,
          box: f.box,
          groupId: f.groupId,
          person: f.personId ? { id: f.personId, name: f.name! } : null,
        })),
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
        .select({
          libraryId: derivatives.libraryId,
          status: derivatives.status,
          bytes: derivatives.bytes,
        })
        .from(derivatives)
        .where(and(eq(derivatives.contentHash, hash), eq(derivatives.kind, kind)));
      if (!row) {
        // No generated image yet: still coming for a photo of this library, else unknown.
        const [file] = await db
          .select({ id: files.id })
          .from(files)
          .where(eq(files.contentHash, hash))
          .limit(1);
        return { status: file ? 'pending' : 'unknown' };
      }
      if (row.status !== 'ready') return { status: row.status };
      if (row.bytes === null) return { status: 'pending' };
      return { key: derivedKey(row.libraryId, hash, kind), size: row.bytes };
    },

    async original(itemId) {
      const [row] = await db
        .select({
          libraryId: files.libraryId,
          sourceId: files.sourceId,
          path: files.path,
          format: files.format,
          hash: files.contentHash,
          missing: files.missingSince,
        })
        .from(items)
        .innerJoin(files, eq(files.id, items.primaryFileId))
        .where(eq(items.id, itemId));
      if (!row) return { ok: false, reason: 'not_found' };
      if (row.missing) return { ok: false, reason: 'file_missing' };
      const file: FileRef = {
        libraryId: row.libraryId,
        sourceId: row.sourceId,
        path: row.path,
        contentHash: row.hash,
        format: row.format,
      };
      const size = await originals.size(file);
      if (size !== null) return { ok: true, file, size, format: row.format, hash: row.hash };
      const folder = await originals.folder();
      const unavailable = folder?.sourceId === row.sourceId && !(await folder.source.isAvailable());
      return { ok: false, reason: unavailable ? 'source_unavailable' : 'file_missing' };
    },

    openOriginal: (file, range) => originals.open(file, range),

    async fullJpeg(file) {
      const hash = file.contentHash;
      const [row] = await db
        .select({ bytes: derivatives.bytes })
        .from(derivatives)
        .where(
          and(
            eq(derivatives.contentHash, hash),
            eq(derivatives.kind, 'full'),
            eq(derivatives.status, 'ready'),
          ),
        );
      const key = derivedKey(file.libraryId, hash, 'full');
      if (row?.bytes) return { key, size: row.bytes };
      const opened = await openImage(originals, file);
      try {
        const { data, info } = await opened.image
          .jpeg({ quality: 90 })
          .toBuffer({ resolveWithObject: true });
        await blob.putIfAbsent(key, data, { contentType: 'image/jpeg' });
        await db
          .insert(derivatives)
          .values({
            contentHash: hash,
            kind: 'full',
            status: 'ready',
            width: info.width,
            height: info.height,
            bytes: data.length,
          })
          .onConflictDoUpdate({
            target: [derivatives.libraryId, derivatives.contentHash, derivatives.kind],
            set: { status: 'ready', bytes: data.length, updatedAt: new Date() },
          });
        return { key, size: data.length };
      } finally {
        await opened.cleanup();
      }
    },

    openDerived: (key, range) => blob.get(key, range),

    async list(q, offset, limit) {
      const where = listWhere(q);
      const rank = await ranking(q);
      const ranked = rankedIds(q, rank, offset, limit);
      const [rows, [count]] = await parallel(
        async () => {
          if (!ranked) {
            return gridBase()
              .where(where)
              .orderBy(...listOrder(q, rank))
              .offset(offset)
              .limit(limit);
          }
          // Best matches: the ids in order, then their grid rows.
          const ids = (await db.execute<{ id: string }>(ranked)).rows.map((r) => r.id);
          if (!ids.length) return [];
          const byId = new Map(
            (await gridBase().where(sql`${items.id} = any(${`{${ids.join(',')}}`}::uuid[])`)).map(
              (r) => [r.id, r],
            ),
          );
          return ids.flatMap((id) => byId.get(id) ?? []);
        },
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
        // Only files in the library's folder are listed for the owner to delete; uploaded
        // originals are never removed, their items just stay hidden (D4.6, D12.2). Paths are
        // relative to the photos root, like the folder's root_path.
        const rows = await tx.execute<{ path: string }>(sql`
          select concat_ws('/', nullif(s.root_path, ''), f.path) as path
          from files f join items i on i.id = f.item_id
          join sources s on s.id = f.source_id and s.kind = 'folder'
          where i.trashed_at is not null and f.missing_since is null
          order by 1`);
        const marked = await tx.execute(sql`
          update items i set trash_emptied_at = now(), updated_at = now()
          where i.trashed_at is not null and i.trash_emptied_at is null
            and exists (select 1 from files f where f.item_id = i.id and f.missing_since is null)`);
        return { paths: rows.rows.map((r) => r.path), items: marked.rowCount ?? 0 };
      });
    },
  };
}
