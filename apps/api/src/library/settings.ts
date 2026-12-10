import { inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { items, settings } from '../db/schema.ts';
import { type Hemisphere, isValidTimeZone } from './dates.ts';
import { refreshEffective } from './effective.ts';

/** Library settings (plan R3, R4). */
export interface LibrarySettings {
  /** Zone for photos whose camera recorded no offset. */
  defaultTimeZone: string;
  /** Which months the seasons cover when the owner enters "Summer 1985". */
  hemisphere: Hemisphere;
}

export function settingsDefaults(envTz: string): LibrarySettings {
  return { defaultTimeZone: isValidTimeZone(envTz) ? envTz : 'UTC', hemisphere: 'north' };
}

export async function getSettings(db: Db, envTz: string): Promise<LibrarySettings> {
  const rows = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, ['defaultTimeZone', 'hemisphere']));
  const out = settingsDefaults(envTz);
  for (const r of rows) {
    if (r.key === 'defaultTimeZone' && typeof r.value === 'string' && isValidTimeZone(r.value)) {
      out.defaultTimeZone = r.value;
    }
    if (r.key === 'hemisphere' && (r.value === 'north' || r.value === 'south'))
      out.hemisphere = r.value;
  }
  return out;
}

/**
 * Saves settings. Changing the default time zone moves the sort moment of every photo that
 * relies on it, so effective values are recomputed for all items (in batches).
 */
export async function updateSettings(
  db: Db,
  envTz: string,
  patch: Partial<LibrarySettings>,
): Promise<LibrarySettings> {
  if (patch.defaultTimeZone !== undefined && !isValidTimeZone(patch.defaultTimeZone)) {
    throw new Error('invalid_time_zone');
  }
  const before = await getSettings(db, envTz);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: [settings.libraryId, settings.key],
        set: { value, updatedAt: new Date() },
      });
  }
  const after = await getSettings(db, envTz);
  if (after.defaultTimeZone !== before.defaultTimeZone) {
    let last = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const ids = (
        await db
          .select({ id: items.id })
          .from(items)
          .where(sql`${items.id} > ${last} and ${items.curTimeZone} is null`)
          .orderBy(items.id)
          .limit(5000)
      ).map((r) => r.id);
      if (ids.length === 0) break;
      await refreshEffective(db, ids, after.defaultTimeZone);
      last = ids.at(-1)!;
    }
  }
  return after;
}
