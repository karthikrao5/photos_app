import { inArray, sql } from 'drizzle-orm';
import { DateTime, FixedOffsetZone } from 'luxon';
import type { Db } from '../db/client.ts';
import { extractedMetadata, files, items } from '../db/schema.ts';

/**
 * Effective values (ADR-0003, D3.1): curated if set, otherwise extracted. Stored on `items` so
 * every list can sort and filter without joins. Curated overrides arrive in chunk 6; this module
 * is where they are merged.
 */
export interface EffectiveValues {
  effSortAt: Date | null;
  effLocalDate: string | null;
  effDatePrecision: 'exact' | 'day' | 'month' | 'season' | 'year' | 'decade' | null;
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

/**
 * The moment a local capture time happened: with the camera's recorded offset when there is one,
 * otherwise in the library's default time zone (plan R3).
 */
export function localToInstant(
  local: string,
  offsetMinutes: number | null,
  defaultZone: string,
): Date | null {
  const zone = offsetMinutes !== null ? FixedOffsetZone.instance(offsetMinutes) : defaultZone;
  const dt = DateTime.fromSQL(local, { zone });
  return dt.isValid ? dt.toJSDate() : null;
}

export function computeEffective(ex: ExtractedInput | null, defaultZone: string): EffectiveValues {
  const instant = ex?.takenLocal
    ? localToInstant(ex.takenLocal, ex.takenOffsetMinutes, defaultZone)
    : null;
  return {
    effSortAt: instant,
    effLocalDate: instant && ex?.takenLocal ? ex.takenLocal.slice(0, 10) : null,
    effDatePrecision: instant ? 'exact' : null,
    effDateLabel: null,
    effRangeStart: instant,
    effRangeEnd: instant,
    effLat: ex?.lat ?? null,
    effLon: ex?.lon ?? null,
    effPlace: null,
  };
}

/** Recomputes effective values for the given items from their primary file. */
export async function refreshEffective(
  db: Db,
  itemIds: string[],
  defaultZone: string,
): Promise<void> {
  for (let i = 0; i < itemIds.length; i += 500) {
    const chunk = itemIds.slice(i, i + 500);
    const rows = await db
      .select({
        id: items.id,
        takenLocal: extractedMetadata.takenLocal,
        takenOffsetMinutes: extractedMetadata.takenOffsetMinutes,
        lat: extractedMetadata.lat,
        lon: extractedMetadata.lon,
      })
      .from(items)
      .leftJoin(files, sql`${files.id} = ${items.primaryFileId}`)
      .leftJoin(extractedMetadata, sql`${extractedMetadata.fileId} = ${files.id}`)
      .where(inArray(items.id, chunk));
    for (const r of rows) {
      const eff = computeEffective(r, defaultZone);
      await db
        .update(items)
        .set({ ...eff, updatedAt: new Date() })
        .where(sql`${items.id} = ${r.id}`);
    }
  }
}
