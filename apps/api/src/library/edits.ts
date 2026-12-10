import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { albums, editChanges, editOperations, items } from '../db/schema.ts';
import {
  buildCuratedDate,
  type CuratedDate,
  type DateInput,
  formatLocal,
  isValidTimeZone,
  parseLocal,
  shiftLocal,
} from './dates.ts';
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';
import { refreshEffective } from './effective.ts';
import { refreshSearchText } from './search-index.ts';
import { type ListQuery, listOrder, listWhere, type Selection } from './lists.ts';
import { getSettings } from './settings.ts';

/**
 * The edit service: the only way curated data is written (plan, "The edit service").
 * One call = one operation in the history (D3.4), however many items it touches. In a single
 * transaction it reads current values, writes new ones, records every actual change, takes
 * changed items out of the Inbox (D4.1), and recomputes effective values.
 */

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

export interface Location {
  lat: number | null;
  lon: number | null;
  place: string | null;
}

export type RevertableField = 'date' | 'timeZone' | 'location';

export interface EditRequest {
  set?: {
    title?: string | null;
    caption?: string | null;
    favorite?: boolean;
    rejected?: boolean;
    date?: DateInput | null;
    timeZone?: string | null;
    location?: Location | null;
  };
  revert?: RevertableField[];
  addTags?: string[];
  removeTags?: string[];
  addPeople?: string[];
  removePeople?: string[];
  /** Batch time shift in minutes, keeping relative spacing (D3.3). */
  shiftMinutes?: number;
  markReviewed?: boolean;
  /** Move to Trash (true) or restore (false) (D4.6). */
  trash?: boolean;
  /** Album membership (D5.1): add (appended in selection order), remove, or move one photo. */
  addToAlbum?: string;
  removeFromAlbum?: string;
  /** Put `itemId` right after `afterItemId` (null = first) in the album's custom order. */
  moveInAlbum?: { albumId: string; itemId: string; afterItemId: string | null };
}

/** Which items an edit applies to: ids, or a list query minus exclusions (D4.3). */
export type { Selection } from './lists.ts';

export interface OperationSummary {
  id: string;
  kind: string;
  summary: string;
  itemCount: number;
  createdAt: string;
  undoOf: string | null;
  undoable: boolean;
  undone: boolean;
  /** Who made it (history lists only): name or email; null for a former member. */
  by?: string | null;
}

export interface EditResult {
  operation: OperationSummary | null;
  affected: number;
  /** Items the edit couldn't apply to (e.g. a time shift on an undated photo). */
  skipped: number;
}

export class EditError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------------------------
// Fields: how each curated field is read from an `items` row and written back as columns.

type ItemRow = typeof items.$inferSelect;
type JsonValue = unknown;

interface ColumnField {
  read(r: ItemRow): JsonValue;
  /** Column name → SQL type, and the column values for a field value. */
  columns: Record<string, string>;
  write(v: JsonValue): Record<string, unknown>;
}

const normLocal = (s: string | null) => {
  if (!s) return null;
  const dt = parseLocal(s);
  return dt ? formatLocal(dt) : s;
};

export const COLUMN_FIELDS: Record<string, ColumnField> = {
  title: { read: (r) => r.title, columns: { title: 'text' }, write: (v) => ({ title: v }) },
  caption: { read: (r) => r.caption, columns: { caption: 'text' }, write: (v) => ({ caption: v }) },
  favorite: {
    read: (r) => r.favorite,
    columns: { favorite: 'boolean' },
    write: (v) => ({ favorite: v }),
  },
  rejected: {
    read: (r) => r.rejected,
    columns: { rejected: 'boolean' },
    write: (v) => ({ rejected: v }),
  },
  inbox: { read: (r) => r.inbox, columns: { inbox: 'boolean' }, write: (v) => ({ inbox: v }) },
  trashedAt: {
    read: (r) => r.trashedAt?.toISOString() ?? null,
    columns: { trashed_at: 'timestamptz' },
    write: (v) => ({ trashed_at: v }),
  },
  trashEmptiedAt: {
    read: (r) => r.trashEmptiedAt?.toISOString() ?? null,
    columns: { trash_emptied_at: 'timestamptz' },
    write: (v) => ({ trash_emptied_at: v }),
  },
  reviewedAt: {
    read: (r) => r.reviewedAt?.toISOString() ?? null,
    columns: { reviewed_at: 'timestamptz' },
    write: (v) => ({ reviewed_at: v }),
  },
  date: {
    read: (r): CuratedDate | null =>
      r.curDatePrecision && r.curLocalTime
        ? {
            precision: r.curDatePrecision,
            local: normLocal(r.curLocalTime)!,
            end: normLocal(r.curRangeEnd ?? r.curLocalTime)!,
            label: r.curDateLabel,
          }
        : null,
    columns: {
      cur_date_precision: 'date_precision',
      cur_local_time: 'timestamp',
      cur_range_end: 'timestamp',
      cur_date_label: 'text',
    },
    write: (v) => {
      const d = v as CuratedDate | null;
      return {
        cur_date_precision: d?.precision ?? null,
        cur_local_time: d?.local ?? null,
        cur_range_end: d?.end ?? null,
        cur_date_label: d?.label ?? null,
      };
    },
  },
  timeZone: {
    read: (r) => r.curTimeZone,
    columns: { cur_time_zone: 'text' },
    write: (v) => ({ cur_time_zone: v }),
  },
  location: {
    read: (r): Location | null =>
      r.curLat !== null || r.curLon !== null || r.curPlace !== null
        ? { lat: r.curLat, lon: r.curLon, place: r.curPlace }
        : null,
    columns: { cur_lat: 'float8', cur_lon: 'float8', cur_place: 'text' },
    write: (v) => {
      const l = v as Location | null;
      return { cur_lat: l?.lat ?? null, cur_lon: l?.lon ?? null, cur_place: l?.place ?? null };
    },
  },
};

/** State changes that don't count as curation, so they don't take an item out of the Inbox. */
const NOT_CURATION = new Set(['inbox', 'trashedAt', 'trashEmptiedAt']);
/** Fields whose change requires effective values to be recomputed. */
const EFFECTIVE_FIELDS = new Set(['date', 'timeZone', 'location']);
/** Membership fields are `tag:<id>` / `person:<id>` with boolean values. */
const MEMBERSHIP = {
  tag: { table: 'item_tags', column: 'tag_id', names: 'tags' },
  person: { table: 'item_people', column: 'person_id', names: 'people' },
} as const;
type MembershipKind = keyof typeof MEMBERSHIP;

export interface Change {
  itemId: string;
  field: string;
  old: JsonValue;
  new: JsonValue;
}

const same = (a: JsonValue, b: JsonValue) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const json = (v: unknown) => sql`${JSON.stringify(v)}::jsonb`;
/**
 * A set of ids as a native uuid[] parameter. Filter with `col = any(...)`, never
 * `col in (select unnest(...))`: Postgres hashes a large `= any` array, so the cost stays linear
 * whatever plan statistics lead to. With the subquery form, a just-created tag (estimated at one
 * row) produced a nested loop over the id list: a 10k-item undo took 5 s instead of 0.5 s.
 */
const uuidArray = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

// ---------------------------------------------------------------------------------------------
// Validation and summaries

function cleanText(v: string | null | undefined, max: number): string | null {
  if (v === null || v === undefined) return null;
  const t = v.trim();
  if (t.length > max) throw new EditError('too_long', `Keep it under ${max} characters.`);
  return t === '' ? null : t;
}

function cleanNames(names: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names ?? []) {
    const n = raw.trim().replace(/\s+/g, ' ');
    if (!n) continue;
    if (n.length > 100) throw new EditError('too_long', 'Names must be under 100 characters.');
    if (seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

function describe(req: EditRequest, dateLabel: string | null, albumTitle = ''): string {
  const parts: string[] = [];
  const s = req.set ?? {};
  const q = (names: string[]) => names.map((n) => `“${n}”`).join(', ');
  if (s.title !== undefined) parts.push(s.title ? 'Set title' : 'Cleared title');
  if (s.caption !== undefined) parts.push(s.caption ? 'Set caption' : 'Cleared caption');
  if (s.favorite !== undefined) parts.push(s.favorite ? 'Marked favorite' : 'Removed favorite');
  if (s.rejected !== undefined) parts.push(s.rejected ? 'Rejected' : 'Unrejected');
  if (s.date !== undefined) parts.push(s.date ? `Set date to ${dateLabel}` : 'Cleared date');
  if (s.timeZone !== undefined)
    parts.push(s.timeZone ? `Set time zone to ${s.timeZone}` : 'Cleared time zone');
  if (s.location !== undefined) parts.push(s.location ? 'Set location' : 'Cleared location');
  for (const f of req.revert ?? [])
    parts.push(`Reverted ${f === 'timeZone' ? 'time zone' : f} to the file's value`);
  if (req.addTags?.length) parts.push(`Added tag ${q(req.addTags)}`);
  if (req.removeTags?.length) parts.push(`Removed tag ${q(req.removeTags)}`);
  if (req.addPeople?.length) parts.push(`Added ${q(req.addPeople)}`);
  if (req.removePeople?.length) parts.push(`Removed ${q(req.removePeople)}`);
  if (req.shiftMinutes) {
    const m = req.shiftMinutes;
    const abs = Math.abs(m);
    const txt =
      abs % 60 === 0
        ? `${abs / 60} h`
        : abs >= 60
          ? `${Math.floor(abs / 60)} h ${abs % 60} min`
          : `${abs} min`;
    parts.push(`Shifted time by ${m > 0 ? '+' : '−'}${txt}`);
  }
  if (req.markReviewed) parts.push('Marked reviewed');
  if (req.trash === true) parts.push('Moved to Trash');
  if (req.trash === false) parts.push('Restored from Trash');
  if (req.addToAlbum) parts.push(`Added to album “${albumTitle}”`);
  if (req.removeFromAlbum) parts.push(`Removed from album “${albumTitle}”`);
  if (req.moveInAlbum) parts.push(`Reordered album “${albumTitle}”`);
  return parts.join(', ') || 'Edit';
}

// ---------------------------------------------------------------------------------------------
// Names → ids for tags and people (unique ignoring case; first spelling kept).

async function resolveNames(
  tx: Tx,
  kind: MembershipKind,
  names: string[],
  create: boolean,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (names.length === 0) return out;
  const table = sql.raw(MEMBERSHIP[kind].names);
  if (create) {
    await tx.execute(sql`
      insert into ${table} (name)
      select n from jsonb_array_elements_text(${json(names)}) as n
      on conflict (library_id, (lower(name))) do nothing`);
  }
  const rows = await tx.execute<{ id: string; key: string }>(sql`
    select id, lower(name) as key from ${table}
    where lower(name) in (select lower(n) from jsonb_array_elements_text(${json(names)}) as n)`);
  for (const r of rows.rows) out.set(r.key, r.id);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Writing changes (shared by edits and undo).

async function writeChanges(tx: Tx, changes: Change[]): Promise<void> {
  const byField = new Map<string, Change[]>();
  for (const c of changes) {
    if (!byField.has(c.field)) byField.set(c.field, []);
    byField.get(c.field)!.push(c);
  }
  // Every column field in one UPDATE: each rewrite of an items row pays for all its indexes, so
  // favorite + date + Inbox on 10k items is one pass, not three. Per field, a flag (s0, s1, …)
  // says whether that item's value changes; otherwise the column keeps its current value.
  const columnFields = [...byField.keys()].filter((f) => COLUMN_FIELDS[f]);
  if (columnFields.length) {
    const rows = new Map<string, Record<string, JsonValue>>();
    const recordCols: string[] = [];
    const assigns: string[] = [];
    columnFields.forEach((field, k) => {
      const col = COLUMN_FIELDS[field]!;
      recordCols.push(`s${k} boolean`);
      for (const [n, type] of Object.entries(col.columns)) {
        recordCols.push(`${n} ${type === 'date_precision' ? 'text' : type}`);
        const value = type === 'date_precision' ? `v.${n}::date_precision` : `v.${n}`;
        assigns.push(`${n} = case when v.s${k} then ${value} else i.${n} end`);
      }
      for (const c of byField.get(field)!) {
        const row = rows.get(c.itemId) ?? { id: c.itemId };
        Object.assign(row, col.write(c.new), { [`s${k}`]: true });
        rows.set(c.itemId, row);
      }
    });
    await tx.execute(sql`
      update items i set ${sql.raw(assigns.join(', '))}, updated_at = now()
      from jsonb_to_recordset(${json([...rows.values()])}) as v(id uuid, ${sql.raw(recordCols.join(', '))})
      where i.id = v.id`);
  }
  for (const [field, list] of byField) {
    if (COLUMN_FIELDS[field]) continue;
    if (field.startsWith('album:')) {
      // Album membership: the value is the member's position, or null when not a member.
      const albumId = field.slice('album:'.length);
      const put = list.filter((c) => c.new !== null).map((c) => ({ i: c.itemId, p: c.new }));
      const drop = list.filter((c) => c.new === null).map((c) => c.itemId);
      if (put.length) {
        await tx.execute(sql`
          insert into album_items (album_id, item_id, position)
          select ${albumId}::uuid, v.i, v.p from jsonb_to_recordset(${json(put)}) as v(i uuid, p text)
          where exists (select 1 from albums where id = ${albumId}::uuid)
          on conflict (album_id, item_id) do update set position = excluded.position`);
      }
      if (drop.length) {
        await tx.execute(sql`
          delete from album_items where album_id = ${albumId}::uuid and item_id = any(${uuidArray(drop)})`);
      }
      await tx.execute(sql`update albums set updated_at = now() where id = ${albumId}::uuid`);
      continue;
    }
    const [kind, refId] = field.split(':') as [MembershipKind, string];
    const m = MEMBERSHIP[kind];
    if (!m || !refId) throw new Error(`unknown field ${field}`);
    const add = list.filter((c) => c.new === true).map((c) => c.itemId);
    const remove = list.filter((c) => c.new !== true).map((c) => c.itemId);
    if (add.length) {
      await tx.execute(sql`
        insert into ${sql.raw(m.table)} (item_id, ${sql.raw(m.column)})
        select id, ${refId}::uuid from unnest(${uuidArray(add)}) as t(id)
        on conflict do nothing`);
    }
    if (remove.length) {
      await tx.execute(sql`
        delete from ${sql.raw(m.table)}
        where ${sql.raw(m.column)} = ${refId}::uuid and item_id = any(${uuidArray(remove)})`);
    }
  }
}

async function recordOperation(
  tx: Tx,
  op: { kind: string; summary: string; undoOf?: string },
  changes: Change[],
): Promise<typeof editOperations.$inferSelect> {
  const itemCount = new Set(changes.map((c) => c.itemId)).size;
  const [row] = await tx
    .insert(editOperations)
    .values({ kind: op.kind, summary: op.summary, itemCount, undoOf: op.undoOf ?? null })
    .returning();
  for (let i = 0; i < changes.length; i += 20_000) {
    const part = changes
      .slice(i, i + 20_000)
      .map((c) => ({ i: c.itemId, f: c.field, o: c.old ?? null, n: c.new ?? null }));
    await tx.execute(sql`
      insert into edit_changes (operation_id, item_id, field, old, new)
      select ${row!.id}::uuid, v.i, v.f, v.o, v.n
      from jsonb_to_recordset(${json(part)}) as v(i uuid, f text, o jsonb, n jsonb)`);
  }
  return row!;
}

async function afterChanges(tx: Tx, changes: Change[], defaultZone: string): Promise<void> {
  const eff = [
    ...new Set(changes.filter((c) => EFFECTIVE_FIELDS.has(c.field)).map((c) => c.itemId)),
  ];
  if (eff.length) await refreshEffective(tx as unknown as Db, eff, defaultZone);
  // Search text (D5.4) covers title, caption, place, tags, people and albums.
  const searchable = changes.filter(
    (c) => SEARCH_FIELDS.has(c.field) || /^(tag|person|album):/.test(c.field),
  );
  if (searchable.length)
    await refreshSearchText(
      tx,
      searchable.map((c) => c.itemId),
    );
}

const SEARCH_FIELDS = new Set(['title', 'caption', 'location']);

// ---------------------------------------------------------------------------------------------
// Undo window (D3.4): the last 30 days or the last 200 operations, whichever covers more.

/**
 * Operations (aliased o2) after `seq` that still have an effect: a later change that was itself
 * undone, and the undo that cancelled it, leave the values as they were, so neither counts.
 */
const laterLive = (seq: number) => sql`
  o2.seq > ${seq}
  and not exists (select 1 from edit_operations u where u.undo_of = o2.id)
  and not (o2.undo_of is not null and (select x.seq from edit_operations x where x.id = o2.undo_of) > ${seq})`;

const UNDO_DAYS = 30;
const UNDO_COUNT = 200;

async function undoFloorSeq(db: Executor): Promise<number> {
  const rows = await db.execute<{ seq: string }>(
    sql`select seq from edit_operations order by seq desc offset ${UNDO_COUNT - 1} limit 1`,
  );
  return rows.rows[0] ? Number(rows.rows[0].seq) : 0;
}

function toSummary(
  op: Omit<typeof editOperations.$inferSelect, 'libraryId' | 'accountId'>,
  floorSeq: number,
  undone: boolean,
  by?: string | null,
): OperationSummary {
  const recent = op.createdAt.getTime() > Date.now() - UNDO_DAYS * 86_400_000 || op.seq >= floorSeq;
  return {
    id: op.id,
    kind: op.kind,
    summary: op.summary,
    itemCount: op.itemCount,
    createdAt: op.createdAt.toISOString(),
    undoOf: op.undoOf,
    undoable: recent && !undone && op.kind !== 'forget',
    undone,
    ...(by !== undefined ? { by } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Album membership (D5.1). Field `album:<id>`; value = fractional position, or null.

async function albumChanges(
  tx: Tx,
  albumId: string,
  ids: string[],
  req: EditRequest,
): Promise<Change[]> {
  const members = (
    await tx.execute<{ item_id: string; position: string }>(sql`
      select item_id, position from album_items where album_id = ${albumId}
      order by position collate "C" for update`)
  ).rows;
  const posOf = new Map(members.map((m) => [m.item_id, m.position]));
  const field = `album:${albumId}`;
  const changes: Change[] = [];

  if (req.addToAlbum) {
    // Append in selection order after the current last member.
    const toAdd = ids.filter((id) => !posOf.has(id));
    const keys = generateNKeysBetween(members.at(-1)?.position ?? null, null, toAdd.length);
    toAdd.forEach((id, i) => changes.push({ itemId: id, field, old: null, new: keys[i] }));
  }
  if (req.removeFromAlbum) {
    for (const id of ids) {
      const p = posOf.get(id);
      if (p !== undefined) changes.push({ itemId: id, field, old: p, new: null });
    }
  }
  if (req.moveInAlbum) {
    const { itemId, afterItemId } = req.moveInAlbum;
    const old = posOf.get(itemId);
    if (old === undefined)
      throw new EditError('not_member', 'That photo is not in this album.', 409);
    const rest = members.filter((m) => m.item_id !== itemId);
    const at = afterItemId === null ? -1 : rest.findIndex((m) => m.item_id === afterItemId);
    if (afterItemId !== null && at === -1)
      throw new EditError('not_member', 'That photo is not in this album.', 409);
    const before = at >= 0 ? rest[at]!.position : null;
    const after = rest[at + 1]?.position ?? null;
    const next = generateKeyBetween(before, after);
    changes.push({ itemId, field, old, new: next });
  }
  return changes;
}

// ---------------------------------------------------------------------------------------------

export function createEditService(db: Db, envTz: string) {
  async function apply(selection: Selection, req: EditRequest): Promise<EditResult> {
    const explicit = 'ids' in selection ? [...new Set(selection.ids)] : null;
    if (explicit?.length === 0) return { operation: null, affected: 0, skipped: 0 };
    const settings = await getSettings(db, envTz);
    const s = req.set ?? {};

    // Validate and normalize the request up front, outside the transaction.
    const newValues: Record<string, JsonValue> = {};
    if (s.title !== undefined) newValues.title = cleanText(s.title, 500);
    if (s.caption !== undefined) newValues.caption = cleanText(s.caption, 10_000);
    if (s.favorite !== undefined) newValues.favorite = s.favorite;
    if (s.rejected !== undefined) newValues.rejected = s.rejected;
    let dateLabel: string | null = null;
    if (s.date !== undefined) {
      if (s.date === null) newValues.date = null;
      else {
        const built = buildCuratedDate(s.date, settings.hemisphere);
        if (typeof built === 'string') throw new EditError('invalid_date', built);
        newValues.date = built;
        dateLabel = built.label ?? built.local.slice(0, built.precision === 'exact' ? 16 : 10);
      }
    }
    if (s.timeZone !== undefined) {
      if (s.timeZone !== null && !isValidTimeZone(s.timeZone)) {
        throw new EditError(
          'invalid_time_zone',
          'Use a time zone name like Europe/Paris or an offset like +05:30.',
        );
      }
      newValues.timeZone = s.timeZone;
    }
    if (s.location !== undefined) {
      const l = s.location;
      if (l) {
        if ((l.lat === null) !== (l.lon === null))
          throw new EditError('invalid_location', 'Enter both latitude and longitude.');
        if (l.lat !== null && (l.lat < -90 || l.lat > 90 || l.lon! < -180 || l.lon! > 180)) {
          throw new EditError(
            'invalid_location',
            'Latitude must be within ±90 and longitude within ±180.',
          );
        }
        const place = cleanText(l.place, 300);
        newValues.location =
          l.lat === null && place === null ? null : { lat: l.lat, lon: l.lon, place };
      } else newValues.location = null;
    }
    for (const f of req.revert ?? []) newValues[f] = null;
    const addTags = cleanNames(req.addTags);
    const removeTags = cleanNames(req.removeTags);
    const addPeople = cleanNames(req.addPeople);
    const removePeople = cleanNames(req.removePeople);
    const shift = req.shiftMinutes ?? 0;
    if (!Number.isInteger(shift) || Math.abs(shift) > 200 * 365 * 24 * 60) {
      throw new EditError('invalid_shift', 'The time shift is out of range.');
    }
    const albumId = req.addToAlbum ?? req.removeFromAlbum ?? req.moveInAlbum?.albumId;
    let albumTitle = '';
    if (albumId) {
      const [album] = await db
        .select({ title: albums.title })
        .from(albums)
        .where(eq(albums.id, albumId));
      if (!album) throw new EditError('not_found', 'No such album.', 404);
      albumTitle = album.title;
    }
    const summary = describe(
      { ...req, addTags, removeTags, addPeople, removePeople },
      dateLabel,
      albumTitle,
    );

    return db.transaction(async (tx) => {
      // A query selection is resolved here, so it sees exactly what the list shows now.
      const ids =
        explicit ??
        (
          await tx.execute<{ id: string }>(sql`
            select id from items
            where ${listWhere((selection as { query: ListQuery }).query)}
              and not (id = any(${uuidArray((selection as { exclude?: string[] }).exclude ?? [])}))
            order by ${sql.join(listOrder((selection as { query: ListQuery }).query), sql`, `)}`)
        ).rows.map((r) => r.id);
      if (ids.length === 0) return { operation: null, affected: 0, skipped: 0 };
      const rows = await tx
        .select()
        .from(items)
        .where(sql`${items.id} = any(${uuidArray(ids)})`)
        .for('update');
      if (rows.length === 0) throw new EditError('not_found', 'No such items.', 404);
      const changes: Change[] = [];
      let skipped = 0;
      for (const r of rows) {
        for (const [field, value] of Object.entries(newValues)) {
          const old = COLUMN_FIELDS[field]!.read(r);
          if (!same(old, value)) changes.push({ itemId: r.id, field, old, new: value });
        }
        if (req.trash === true && r.trashedAt === null) {
          changes.push({
            itemId: r.id,
            field: 'trashedAt',
            old: null,
            new: new Date().toISOString(),
          });
        }
        if (req.trash === false && r.trashedAt !== null) {
          changes.push({
            itemId: r.id,
            field: 'trashedAt',
            old: r.trashedAt.toISOString(),
            new: null,
          });
          if (r.trashEmptiedAt) {
            changes.push({
              itemId: r.id,
              field: 'trashEmptiedAt',
              old: r.trashEmptiedAt.toISOString(),
              new: null,
            });
          }
        }
        if (req.markReviewed && r.reviewedAt === null) {
          changes.push({
            itemId: r.id,
            field: 'reviewedAt',
            old: null,
            new: new Date().toISOString(),
          });
        }
      }

      if (shift !== 0) {
        // Shift the effective local time: the curated exact time, else the file's time.
        const taken = await tx.execute<{ id: string; taken_local: string | null }>(sql`
          select i.id, em.taken_local::text as taken_local from items i
          left join extracted_metadata em on em.file_id = i.primary_file_id
          where i.id = any(${uuidArray(ids)})`);
        const takenBy = new Map(taken.rows.map((t) => [t.id, t.taken_local]));
        for (const r of rows) {
          const cur = COLUMN_FIELDS.date!.read(r) as CuratedDate | null;
          const base = cur
            ? cur.precision === 'exact'
              ? cur.local
              : null
            : (takenBy.get(r.id) ?? null);
          const shifted = base ? shiftLocal(base, shift) : null;
          if (!shifted) {
            skipped++;
            continue;
          }
          const value: CuratedDate = {
            precision: 'exact',
            local: shifted,
            end: shifted,
            label: cur?.label ?? null,
          };
          changes.push({ itemId: r.id, field: 'date', old: cur, new: value });
        }
      }

      for (const [kind, add, remove] of [
        ['tag', addTags, removeTags],
        ['person', addPeople, removePeople],
      ] as const) {
        if (!add.length && !remove.length) continue;
        const addIds = [...(await resolveNames(tx, kind, add, true)).values()];
        const removeIds = [...(await resolveNames(tx, kind, remove, false)).values()].filter(
          (id) => !addIds.includes(id),
        );
        const refs = [...addIds, ...removeIds];
        const m = MEMBERSHIP[kind];
        const existing = await tx.execute<{ item_id: string; ref: string }>(sql`
          select item_id, ${sql.raw(m.column)} as ref from ${sql.raw(m.table)}
          where item_id = any(${uuidArray(ids)}) and ${sql.raw(m.column)} = any(${uuidArray(refs)})`);
        const has = new Set(existing.rows.map((e) => `${e.item_id}:${e.ref}`));
        for (const r of rows) {
          for (const ref of addIds) {
            if (!has.has(`${r.id}:${ref}`))
              changes.push({ itemId: r.id, field: `${kind}:${ref}`, old: false, new: true });
          }
          for (const ref of removeIds) {
            if (has.has(`${r.id}:${ref}`))
              changes.push({ itemId: r.id, field: `${kind}:${ref}`, old: true, new: false });
          }
        }
      }
      if (albumId) changes.push(...(await albumChanges(tx, albumId, ids, req)));

      // Leaving the Inbox (D4.1): any curated change takes the item out; recorded, so undo restores it.
      const changed = new Set(changes.map((c) => c.itemId));
      const curated = new Set(
        changes.filter((c) => !NOT_CURATION.has(c.field)).map((c) => c.itemId),
      );
      for (const r of rows) {
        if (r.inbox && curated.has(r.id))
          changes.push({ itemId: r.id, field: 'inbox', old: true, new: false });
      }

      if (changes.length === 0) return { operation: null, affected: 0, skipped };
      await writeChanges(tx, changes);
      const op = await recordOperation(tx, { kind: 'edit', summary }, changes);
      await afterChanges(tx, changes, settings.defaultTimeZone);
      return {
        operation: toSummary(op, 0, false),
        affected: changed.size,
        skipped,
      };
    });
  }

  async function undo(opId: string): Promise<EditResult> {
    const settings = await getSettings(db, envTz);
    return db.transaction(async (tx) => {
      // Serialize undos so two can't race on the same operation.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('photos.undo'))`);
      const [op] = await tx.select().from(editOperations).where(eq(editOperations.id, opId));
      if (!op) throw new EditError('not_found', 'No such operation.', 404);
      if (op.kind === 'forget') {
        throw new EditError('not_undoable', 'Forgetting missing items cannot be undone.', 409);
      }
      const [already] = await tx
        .select({ id: editOperations.id })
        .from(editOperations)
        .where(eq(editOperations.undoOf, opId))
        .limit(1);
      if (already) throw new EditError('already_undone', 'This change was already undone.', 409);
      const floor = await undoFloorSeq(tx);
      if (!toSummary(op, floor, false).undoable) {
        throw new EditError(
          'too_old',
          'Only changes from the last 30 days (or the last 200 changes) can be undone.',
          409,
        );
      }

      // Conflicts: a later operation changed the same item and field (D3.4).
      const conflicts = await tx.execute<{
        item_id: string;
        field: string;
        operation_id: string;
        summary: string;
      }>(sql`
        select distinct on (c2.item_id, c2.field) c2.item_id, c2.field, o2.id as operation_id, o2.summary
        from edit_changes c1
        join edit_changes c2 on c2.item_id = c1.item_id and c2.field = c1.field
        join edit_operations o2 on o2.id = c2.operation_id
        where c1.operation_id = ${opId} and c1.field <> 'inbox' and ${laterLive(op.seq)}
        order by c2.item_id, c2.field, o2.seq desc
        limit 50`);
      if (conflicts.rows.length) {
        throw new EditError(
          'undo_conflict',
          `Can't undo: ${conflicts.rows.length >= 50 ? 'many' : conflicts.rows.length} of the changed values were edited again later. Undo those changes first.`,
          409,
          conflicts.rows.map((c) => ({
            itemId: c.item_id,
            field: c.field,
            operationId: c.operation_id,
            summary: c.summary,
          })),
        );
      }

      const changes = await tx.select().from(editChanges).where(eq(editChanges.operationId, opId));
      // Restore the Inbox only for items no later operation touched (they've been curated since).
      const touchedLater = new Set(
        (
          await tx.execute<{ item_id: string }>(sql`
            select distinct c2.item_id from edit_changes c1
            join edit_changes c2 on c2.item_id = c1.item_id
            join edit_operations o2 on o2.id = c2.operation_id
            where c1.operation_id = ${opId} and c1.field = 'inbox' and ${laterLive(op.seq)}`)
        ).rows.map((r) => r.item_id),
      );
      const reverse: Change[] = changes
        .filter((c) => !(c.field === 'inbox' && touchedLater.has(c.itemId)))
        .map((c) => ({ itemId: c.itemId, field: c.field, old: c.new, new: c.old }));
      if (reverse.length) await writeChanges(tx, reverse);
      const undoOp = await recordOperation(
        tx,
        { kind: 'undo', summary: `Undo: ${op.summary}`, undoOf: opId },
        reverse,
      );
      await afterChanges(tx, reverse, settings.defaultTimeZone);
      return {
        operation: toSummary(undoOp, floor, false),
        affected: new Set(reverse.map((c) => c.itemId)).size,
        skipped: 0,
      };
    });
  }

  async function recent(limit = 50): Promise<OperationSummary[]> {
    const ops = await db
      .select()
      .from(editOperations)
      .orderBy(desc(editOperations.seq))
      .limit(limit);
    const floor = await undoFloorSeq(db);
    const undone = await undoneSet(ops.map((o) => o.id));
    const names = await accountNames(ops.map((o) => o.accountId));
    return ops.map((o) => toSummary(o, floor, undone.has(o.id), names.get(o.accountId) ?? null));
  }

  /**
   * Display names of the accounts that made operations. Row-level security shows only this
   * library's members, so a former member's operations come back without a name.
   */
  async function accountNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await db.execute<{ id: string; name: string }>(
      sql`select id, coalesce(name, email) as name from accounts where id = any(${uuidArray(unique)})`,
    );
    return new Map(rows.rows.map((r) => [r.id, r.name]));
  }

  async function undoneSet(opIds: string[]): Promise<Set<string>> {
    if (opIds.length === 0) return new Set();
    const rows = await db.execute<{ undo_of: string }>(
      sql`select undo_of from edit_operations where undo_of = any(${uuidArray(opIds)})`,
    );
    return new Set(rows.rows.map((r) => r.undo_of));
  }

  /**
   * An item's edit history, newest first, with tag/person names resolved; null when the item
   * isn't in this library.
   */
  async function itemHistory(itemId: string, limit = 100) {
    const [exists] = await db.select({ id: items.id }).from(items).where(eq(items.id, itemId));
    if (!exists) return null;
    const rows = await db
      .select({
        opId: editOperations.id,
        seq: editOperations.seq,
        kind: editOperations.kind,
        summary: editOperations.summary,
        itemCount: editOperations.itemCount,
        createdAt: editOperations.createdAt,
        undoOf: editOperations.undoOf,
        accountId: editOperations.accountId,
        field: editChanges.field,
        old: editChanges.old,
        new: editChanges.new,
      })
      .from(editChanges)
      .innerJoin(editOperations, eq(editOperations.id, editChanges.operationId))
      .where(and(eq(editChanges.itemId, itemId)))
      .orderBy(desc(editOperations.seq), editChanges.field)
      .limit(limit * 4);
    const refIds = rows.filter((r) => r.field.includes(':')).map((r) => r.field.split(':')[1]!);
    const names = new Map<string, string>();
    if (refIds.length) {
      const found = await db.execute<{ id: string; name: string }>(sql`
        select id, name from tags where id = any(${uuidArray(refIds)})
        union all select id, name from people where id = any(${uuidArray(refIds)})
        union all select id, title as name from albums where id = any(${uuidArray(refIds)})`);
      for (const f of found.rows) names.set(f.id, f.name);
    }
    const floor = await undoFloorSeq(db);
    const undone = await undoneSet([...new Set(rows.map((r) => r.opId))]);
    const by = await accountNames(rows.map((r) => r.accountId));
    const ops = new Map<
      string,
      {
        operation: OperationSummary;
        changes: { field: string; label: string | null; old: unknown; new: unknown }[];
      }
    >();
    for (const r of rows) {
      if (!ops.has(r.opId)) {
        if (ops.size >= limit) break;
        ops.set(r.opId, {
          operation: toSummary(
            {
              id: r.opId,
              seq: r.seq,
              kind: r.kind,
              summary: r.summary,
              itemCount: r.itemCount,
              createdAt: r.createdAt,
              undoOf: r.undoOf,
            },
            floor,
            undone.has(r.opId),
            by.get(r.accountId) ?? null,
          ),
          changes: [],
        });
      }
      const [kind, ref] = r.field.split(':');
      ops.get(r.opId)!.changes.push({
        field: ref ? ({ tag: 'tags', person: 'people', album: 'albums' }[kind!] ?? kind!) : r.field,
        label: ref ? (names.get(ref) ?? null) : null,
        old: r.old,
        new: r.new,
      });
    }
    return [...ops.values()];
  }

  return { apply, undo, recent, itemHistory };
}

export type EditService = ReturnType<typeof createEditService>;
