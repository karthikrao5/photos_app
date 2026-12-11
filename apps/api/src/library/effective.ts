import { inArray, sql } from 'drizzle-orm';
import { refreshItemPlaces } from './places.ts';
import type { Db } from '../db/client.ts';
import { extractedMetadata, files, items } from '../db/schema.ts';
import { instantOf, type Precision, resolveZone } from './dates.ts';

/**
 * Effective values (ADR-0003, D3.1): curated if set, otherwise extracted. Stored on `items` so
 * every list can sort and filter without joins, and recomputed whenever either layer changes.
 */
export interface EffectiveValues {
  effSortAt: Date | null;
  effLocalDate: string | null;
  effDatePrecision: Precision | null;
  effDateLabel: string | null;
  effRangeStart: Date | null;
  effRangeEnd: Date | null;
  effLat: number | null;
  effLon: number | null;
  effPlace: string | null;
}

export interface ExtractedInput {
  takenLocal: string | null;
  takenOffsetMinutes: number | null;
  lat: number | null;
  lon: number | null;
}

export interface CuratedInput {
  curDatePrecision: Precision | null;
  curLocalTime: string | null;
  curRangeEnd: string | null;
  curDateLabel: string | null;
  curTimeZone: string | null;
  curLat: number | null;
  curLon: number | null;
  curPlace: string | null;
}

export const NO_CURATION: CuratedInput = {
  curDatePrecision: null,
  curLocalTime: null,
  curRangeEnd: null,
  curDateLabel: null,
  curTimeZone: null,
  curLat: null,
  curLon: null,
  curPlace: null,
};

/** Kept for callers that only have extracted values. */
export function localToInstant(
  local: string,
  offsetMinutes: number | null,
  defaultZone: string,
): Date | null {
  return instantOf(local, resolveZone(null, offsetMinutes, defaultZone));
}

export function computeEffective(
  ex: ExtractedInput | null,
  defaultZone: string,
  cur: CuratedInput = NO_CURATION,
): EffectiveValues {
  const zone = resolveZone(cur.curTimeZone, ex?.takenOffsetMinutes ?? null, defaultZone);
  let date: Pick<
    EffectiveValues,
    | 'effSortAt'
    | 'effLocalDate'
    | 'effDatePrecision'
    | 'effDateLabel'
    | 'effRangeStart'
    | 'effRangeEnd'
  >;

  if (cur.curDatePrecision && cur.curLocalTime) {
    const start = instantOf(cur.curLocalTime, zone);
    const end = cur.curRangeEnd ? instantOf(cur.curRangeEnd, zone) : start;
    date = {
      // Approximate dates sort at the start of their range (D3.3).
      effSortAt: start,
      effLocalDate: start ? cur.curLocalTime.slice(0, 10) : null,
      effDatePrecision: start ? cur.curDatePrecision : null,
      effDateLabel: start ? cur.curDateLabel : null,
      effRangeStart: start,
      effRangeEnd: end,
    };
  } else {
    const instant = ex?.takenLocal ? instantOf(ex.takenLocal, zone) : null;
    date = {
      effSortAt: instant,
      effLocalDate: instant ? ex!.takenLocal!.slice(0, 10) : null,
      effDatePrecision: instant ? 'exact' : null,
      effDateLabel: null,
      effRangeStart: instant,
      effRangeEnd: instant,
    };
  }

  const curatedCoords = cur.curLat !== null && cur.curLon !== null;
  return {
    ...date,
    effLat: curatedCoords ? cur.curLat : (ex?.lat ?? null),
    effLon: curatedCoords ? cur.curLon : (ex?.lon ?? null),
    effPlace: cur.curPlace,
  };
}

const BATCH = 5000;

/**
 * Recomputes and stores effective values for the given items from their primary file's
 * extracted metadata and their curated overrides. Set-based: one read and one write per batch.
 */
export async function refreshEffective(
  db: Db,
  itemIds: string[],
  defaultZone: string,
): Promise<void> {
  for (let i = 0; i < itemIds.length; i += BATCH) {
    const chunk = itemIds.slice(i, i + BATCH);
    const rows = await db
      .select({
        id: items.id,
        takenLocal: extractedMetadata.takenLocal,
        takenOffsetMinutes: extractedMetadata.takenOffsetMinutes,
        lat: extractedMetadata.lat,
        lon: extractedMetadata.lon,
        make: extractedMetadata.make,
        model: extractedMetadata.model,
        curDatePrecision: items.curDatePrecision,
        curLocalTime: items.curLocalTime,
        curRangeEnd: items.curRangeEnd,
        curDateLabel: items.curDateLabel,
        curTimeZone: items.curTimeZone,
        curLat: items.curLat,
        curLon: items.curLon,
        curPlace: items.curPlace,
      })
      .from(items)
      .leftJoin(files, sql`${files.id} = ${items.primaryFileId}`)
      .leftJoin(extractedMetadata, sql`${extractedMetadata.fileId} = ${files.id}`)
      .where(inArray(items.id, chunk));
    if (rows.length === 0) continue;
    const values = rows.map((r) => {
      const e = computeEffective(r, defaultZone, r);
      return {
        id: r.id,
        sort_at: e.effSortAt?.toISOString() ?? null,
        local_date: e.effLocalDate,
        precision: e.effDatePrecision,
        label: e.effDateLabel,
        range_start: e.effRangeStart?.toISOString() ?? null,
        range_end: e.effRangeEnd?.toISOString() ?? null,
        lat: e.effLat,
        lon: e.effLon,
        place: e.effPlace,
        camera: [r.make, r.model].filter(Boolean).join(' ').toLowerCase() || null,
      };
    });
    // Rows locked in id order, like every bulk update of items (analysis-text.ts).
    const updated = await db.execute<{ id: string; moved: boolean }>(sql`
      update items i set
        eff_sort_at = v.sort_at,
        eff_local_date = v.local_date,
        eff_date_precision = v.precision::date_precision,
        eff_date_label = v.label,
        eff_range_start = v.range_start,
        eff_range_end = v.range_end,
        eff_lat = v.lat,
        eff_lon = v.lon,
        eff_place = v.place,
        eff_camera = v.camera,
        updated_at = now()
      from jsonb_to_recordset(${JSON.stringify(values)}::jsonb) as v(
        id uuid, sort_at timestamptz, local_date date, precision text, label text,
        range_start timestamptz, range_end timestamptz, lat float8, lon float8, place text,
        camera text)
      where i.id = v.id
      returning i.id, (old.eff_lat is distinct from new.eff_lat
        or old.eff_lon is distinct from new.eff_lon
        or old.eff_place is distinct from new.eff_place) as moved`);
    // The named place nearest the effective location (ADR-0016, D16.3), for photos whose
    // location changed: a date shift doesn't look places up again.
    const moved = updated.rows.filter((r) => r.moved).map((r) => r.id);
    if (moved.length) await refreshItemPlaces(db, { itemIds: moved });
  }
}
