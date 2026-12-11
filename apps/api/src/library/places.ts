import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';

/**
 * Place names for photos' locations (ADR-0016, D16.3), from GeoNames data bundled with the
 * app: no coordinates leave the installation. GeoNames is CC BY 4.0 (https://www.geonames.org).
 */

type Exec = Pick<Db, 'execute'>;

/** A city within this distance names the photo. */
export const CITY_KM = 50;
/** Beyond CITY_KM and within this, only the region and country do; beyond, nothing (sea). */
export const REGION_KM = 200;

/** Lower case without accents, for matching "Zurich" to Zürich (D16.4). */
export function foldPlace(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/ß/g, 'ss')
    .replace(/[øØ]/g, 'o')
    .replace(/[łŁ]/g, 'l')
    .replace(/[đĐ]/g, 'd')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** The files `places:load` reads, in GeoNames' dump format. */
export const PLACE_FILES = ['cities1000.txt', 'admin1CodesASCII.txt', 'countryInfo.txt'] as const;

export interface PlaceRow {
  id: number;
  name: string;
  region: string | null;
  country: string | null;
  countryCode: string;
  lat: number;
  lon: number;
  population: number;
}

/** GeoNames feature codes that aren't a town or city in their own right. */
const SKIPPED_CODES = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH']);

async function* lines(file: string): AsyncGenerator<string[]> {
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || line.startsWith('#')) continue;
    yield line.split('\t');
  }
}

/** Reads GeoNames' cities1000, admin1 codes and country info from `dir`. */
/**
 * Drops numbered sections of a city ("Paris 15 Vaugirard", "Lyon 03", "Marseille 08"), which
 * GeoNames lists as towns of their own: a photo there is in the city (D16.3). A section is a
 * place named "<city> <number>…" near a bigger place called <city> in the same country.
 */
export function dropCitySections(rows: PlaceRow[]): PlaceRow[] {
  const byName = new Map<string, PlaceRow[]>();
  for (const r of rows) {
    const k = `${r.countryCode}|${r.name}`;
    byName.set(k, [...(byName.get(k) ?? []), r]);
  }
  return rows.filter((r) => {
    const m = /^(.+?) \d/.exec(r.name);
    if (!m) return true;
    const city = byName
      .get(`${r.countryCode}|${m[1]}`)
      ?.find(
        (c) =>
          c.population > r.population &&
          Math.abs(c.lat - r.lat) < 0.3 &&
          Math.abs(c.lon - r.lon) < 0.5,
      );
    return !city;
  });
}

export async function* readPlaces(dir: string): AsyncGenerator<PlaceRow> {
  const regions = new Map<string, string>();
  for await (const [code, name] of lines(path.join(dir, 'admin1CodesASCII.txt'))) {
    if (code && name) regions.set(code, name);
  }
  const countries = new Map<string, string>();
  for await (const cols of lines(path.join(dir, 'countryInfo.txt'))) {
    if (cols[0] && cols[4]) countries.set(cols[0], cols[4]);
  }
  for await (const c of lines(path.join(dir, 'cities1000.txt'))) {
    const [id, name, , , lat, lon, , code, cc, , admin1, , , , population] = c;
    // Towns and cities only (D16.3): not sections of a city ("Paris 07 Palais-Bourbon"),
    // nor historical, abandoned or destroyed places.
    if (code && SKIPPED_CODES.has(code)) continue;
    const la = Number(lat);
    const lo = Number(lon);
    if (!id || !name || !cc || !Number.isFinite(la) || !Number.isFinite(lo)) continue;
    yield {
      id: Number(id),
      name,
      region: regions.get(`${cc}.${admin1}`) ?? null,
      country: countries.get(cc) ?? null,
      countryCode: cc,
      lat: la,
      lon: lo,
      population: Number(population) || 0,
    };
  }
}

/** SHA-256 over the three files, to know whether the loaded data is current. */
export async function placesFingerprint(dir: string): Promise<string | null> {
  const h = createHash('sha256');
  for (const f of PLACE_FILES) {
    try {
      h.update(await readFile(path.join(dir, f)));
    } catch {
      return null;
    }
  }
  return h.digest('hex');
}

export async function hasPlaceFiles(dir: string): Promise<boolean> {
  try {
    await Promise.all(PLACE_FILES.map((f) => access(path.join(dir, f))));
    return true;
  } catch {
    return false;
  }
}

const META_KEY = 'places';
const BATCH = 5000;

export interface LoadResult {
  loaded: boolean;
  count: number;
  sha256: string | null;
}

/**
 * Loads the place files into `places` unless the same files are loaded already (by SHA-256),
 * then renames every item. Runs as the table owner (the migrate step or a server command).
 * Refuses data with implausibly few places, so a broken download can't empty the table.
 */
export async function loadPlaces(
  db: Db,
  dir: string,
  opts: { minPlaces?: number; force?: boolean } = {},
): Promise<LoadResult> {
  const sha256 = await placesFingerprint(dir);
  if (!sha256) return { loaded: false, count: 0, sha256: null };
  const [meta] = (
    await db.execute<{ value: { sha256: string; count: number } }>(
      sql`select value from app_meta where key = ${META_KEY}`,
    )
  ).rows;
  if (!opts.force && meta?.value.sha256 === sha256) {
    return { loaded: false, count: meta.value.count, sha256 };
  }
  let rows: PlaceRow[] = [];
  for await (const p of readPlaces(dir)) rows.push(p);
  rows = dropCitySections(rows);
  const min = opts.minPlaces ?? 100_000;
  if (rows.length < min) {
    throw new Error(`The place files in ${dir} have ${rows.length} places; expected ${min}+.`);
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`truncate places`);
    for (let i = 0; i < rows.length; i += BATCH) {
      const values = rows.slice(i, i + BATCH).map((p) => ({
        ...p,
        key: foldPlace([p.name, p.region, p.country].filter(Boolean).join(' ')),
      }));
      await tx.execute(sql`
        insert into places (id, name, region, country, country_code, lat, lon, point, population, key)
        select id, name, region, country, "countryCode", lat, lon, point(lon, lat), population, key
        from jsonb_to_recordset(${JSON.stringify(values)}::jsonb) as v(
          id int, name text, region text, country text, "countryCode" text,
          lat float8, lon float8, population int, key text)`);
    }
    await tx.execute(sql`
      insert into app_meta (key, value) values (${META_KEY}, ${JSON.stringify({ sha256, count: rows.length })}::jsonb)
      on conflict (key) do update set value = excluded.value, updated_at = now()`);
  });
  await refreshItemPlaces(db, 'all');
  return { loaded: true, count: rows.length, sha256 };
}

const R = 6371;
const km = (lat: ReturnType<typeof sql>, lon: ReturnType<typeof sql>) => sql`
  2 * ${R} * asin(sqrt(
    power(sin(radians(c.lat - ${lat}) / 2), 2)
    + cos(radians(${lat})) * cos(radians(c.lat)) * power(sin(radians(c.lon - ${lon}) / 2), 2)))`;

/**
 * Sets each item's city, region, country and place key from its effective location: the
 * nearest place by great-circle distance among the 10 nearest by `<->` (searched also across
 * the antimeridian). City within CITY_KM, region and country within REGION_KM.
 */
export async function refreshItemPlaces(
  db: Exec,
  scope: { itemIds: string[] } | 'all',
): Promise<void> {
  const where =
    scope === 'all' ? sql`true` : sql`i.id = any(${`{${scope.itemIds.join(',')}}`}::uuid[])`;
  if (scope !== 'all' && scope.itemIds.length === 0) return;
  await db.execute(sql`
    with near as (
      select i.id, n.name, n.region, n.country, n.d
      from items i
      left join lateral (
        select c.name, c.region, c.country, ${km(sql`i.eff_lat`, sql`i.eff_lon`)} as d
        from (
          (select * from places p order by p.point <-> point(i.eff_lon, i.eff_lat) limit 25)
          union all
          (select * from places p order by p.point <-> point(i.eff_lon + 360, i.eff_lat) limit 3)
          union all
          (select * from places p order by p.point <-> point(i.eff_lon - 360, i.eff_lat) limit 3)
        ) c
        -- A town reaches further the more people live there (about 7 km for Paris, under
        -- 2 km for a suburb of 30,000), so a photo at the Eiffel Tower is in Paris, though
        -- Vanves's centre is nearer than Paris's. The town reaching closest wins.
        order by ${km(sql`i.eff_lat`, sql`i.eff_lon`)} / (1 + 0.004 * sqrt(c.population)) limit 1
      ) n on i.eff_lat is not null and i.eff_lon is not null
      where ${where}
    ), v as (
      select id,
        case when d <= ${CITY_KM} then name end as city,
        case when d <= ${REGION_KM} then region end as region,
        case when d <= ${REGION_KM} then country end as country
      from near
    ), l as (
      -- Locked in id order (see analysis-text.ts), so concurrent bulk updates don't deadlock.
      select i.id from items i join v on v.id = i.id
      where i.eff_city is distinct from v.city or i.eff_region is distinct from v.region
        or i.eff_country is distinct from v.country
        or i.eff_place_key is distinct from coalesce(fold_place(concat_ws(' ', i.eff_place, v.city, v.region, v.country)), '')
      order by i.id
      for update of i
    )
    update items i set
      eff_city = v.city, eff_region = v.region, eff_country = v.country,
      eff_place_key = coalesce(fold_place(concat_ws(' ', i.eff_place, v.city, v.region, v.country)), '')
    from v join l on l.id = v.id
    where i.id = v.id`);
}

/** Where the place files are: PLACES_DIR, else bundled next to the app, else the dev copy. */
export function placesDir(configured: string | undefined): string {
  return configured ?? path.resolve(process.cwd(), 'geonames');
}
