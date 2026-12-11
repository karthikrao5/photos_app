import { createHash } from 'node:crypto';
import { parseDateValue, quoteValue } from '@photos/shared';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { foldPlace } from '../library/places.ts';
import { ANALYSIS_CATEGORIES } from '../db/schema.ts';
import { type ModelClient, type QueryContext, type QueryInterpretation } from './model-client.ts';

/**
 * Typed sentences in the search box (ADR-0016, D16.4; plan chunk 24). The deployment's model
 * service turns "Photos in Paris from 2024 with David" into ordinary chips; names it offers
 * that the library doesn't have become description text, never invented filters. Without a
 * model service (or when it fails), local rules do the same with the library's names.
 */

const LIMIT = 500;
const CACHE_DAYS = 30;

export interface Vocabulary {
  people: string[];
  albums: string[];
  tags: string[];
  categories: string[];
  places: string[];
}

/** The library's names offered to the model: the most used 500 of each. */
export async function vocabulary(db: Db): Promise<Vocabulary> {
  const names = async (q: ReturnType<typeof sql>) =>
    (await db.execute<{ name: string }>(q)).rows.map((r) => r.name);
  const [people, albums, tags, places] = await Promise.all([
    names(sql`select p.name from people p left join item_people_effective j on j.person_id = p.id
      group by p.id order by count(distinct j.item_id) desc, p.name limit ${LIMIT}`),
    names(sql`select a.title as name from albums a left join album_items j on j.album_id = a.id
      group by a.id order by count(j.item_id) desc, a.title limit ${LIMIT}`),
    names(sql`select t.name from tags t left join item_tags j on j.tag_id = t.id
      group by t.id order by count(j.item_id) desc, t.name limit ${LIMIT}`),
    names(sql`select x.name from items i,
        unnest(array[i.eff_city, i.eff_region, i.eff_country]) as x(name)
      where x.name is not null group by x.name order by count(*) desc, x.name limit ${LIMIT}`),
  ]);
  return { people, albums, tags, categories: [...ANALYSIS_CATEGORIES], places };
}

type Field = 'person' | 'album' | 'tag' | 'category' | 'place';
const LISTS: [keyof Vocabulary, Field][] = [
  ['people', 'person'],
  ['albums', 'album'],
  ['tags', 'tag'],
  ['categories', 'category'],
  ['places', 'place'],
];

/** Looks a name up in a list, ignoring case (and accents, for places). */
function lookup(list: string[], name: string, field: Field): string | undefined {
  const k = field === 'place' ? foldPlace(name) : name.trim().toLowerCase();
  return list.find((n) => (field === 'place' ? foldPlace(n) : n.toLowerCase()) === k);
}

function dateFilter(from: string | null, to: string | null): string | null {
  const v =
    from && to
      ? from === to
        ? from
        : `${from}..${to}`
      : from
        ? `${from}..`
        : to
          ? `..${to}`
          : null;
  return v && parseDateValue(v) ? `date:${v}` : null;
}

const describe = (text: string) => `shows:${quoteValue(text.replace(/"/g, '').trim())}`;

/** Maps an interpretation onto the search language, keeping only the library's names. */
export function toQuery(i: QueryInterpretation, v: Vocabulary): string {
  const parts: string[] = [];
  const unknown: string[] = [];
  for (const [list, field] of LISTS) {
    for (const name of i[list]) {
      const hit = lookup(v[list], name, field);
      if (hit) parts.push(`${field}:${quoteValue(hit)}`);
      else unknown.push(name);
    }
  }
  const date = dateFilter(i.dateFrom, i.dateTo);
  if (date) parts.push(date);
  if (i.favorites) parts.push('fav');
  const text = [i.description, ...unknown].filter(Boolean).join(' ').trim();
  if (text) parts.push(describe(text));
  return [...new Set(parts)].join(' ');
}

const STOP = new Set(
  'a an and all any at by for from in into me my of on or our photo photos picture pictures pics show some the their to with taken'.split(
    ' ',
  ),
);

/**
 * Without a model service: the library's names (up to three words long), years and
 * "favorites" become filters; the other words, less common ones, one description chip.
 */
export function interpretLocally(sentence: string, v: Vocabulary): string {
  const words = sentence
    .replace(/[.,!?;]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const parts: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < words.length;) {
    let matched = 0;
    for (let n = Math.min(3, words.length - i); n >= 1 && !matched; n--) {
      const phrase = words.slice(i, i + n).join(' ');
      if (n === 1 && STOP.has(phrase.toLowerCase())) break;
      for (const [list, field] of LISTS) {
        const hit = lookup(v[list], phrase, field);
        if (hit) {
          parts.push(`${field}:${quoteValue(hit)}`);
          matched = n;
          break;
        }
      }
    }
    if (matched) {
      i += matched;
      continue;
    }
    const w = words[i]!;
    const lw = w.toLowerCase();
    if (/^\d{4}$/.test(w) && parseDateValue(w)) parts.push(`date:${w}`);
    else if (/^favou?rites?$/.test(lw)) parts.push('fav');
    else if (!STOP.has(lw)) rest.push(w);
    i++;
  }
  if (rest.length) parts.push(describe(rest.join(' ')));
  return [...new Set(parts)].join(' ');
}

export interface Interpretation {
  query: string;
  /** Who interpreted it: the model service, or the local rules. */
  by: 'model' | 'words';
}

export interface InterpreterDeps {
  db: Db;
  client: ModelClient | null;
  timeZone: () => Promise<string>;
  now?: () => Date;
}

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');

/** Interprets a sentence in the current library, through the cache. */
export async function interpretSentence(
  d: InterpreterDeps,
  sentence: string,
): Promise<Interpretation> {
  const text = normalize(sentence).slice(0, 500);
  const v = await vocabulary(d.db);
  if (!d.client) return { query: interpretLocally(text, v), by: 'words' };
  const tz = await d.timeZone();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(
    (d.now ?? (() => new Date()))(),
  );
  const context: QueryContext = { today, timeZone: tz, ...v };
  const key = createHash('sha256')
    .update(JSON.stringify([d.client.model, text.toLowerCase(), context]))
    .digest('hex');
  const [hit] = (
    await d.db.execute<{ query: string }>(sql`
      select query from query_interpretations
      where key = ${key} and created_at > now() - make_interval(days => ${CACHE_DAYS})`)
  ).rows;
  if (hit) return { query: hit.query, by: 'model' };
  let query: string;
  try {
    query = toQuery(await d.client.interpretQuery(text, context), v);
  } catch {
    // The model service is down or answered nonsense: the local rules still give a search.
    return { query: interpretLocally(text, v), by: 'words' };
  }
  await d.db.execute(sql`
    insert into query_interpretations (key, model, query) values (${key}, ${d.client.model}, ${query})
    on conflict (library_id, key) do update set query = excluded.query, created_at = now()`);
  await d.db.execute(sql`delete from query_interpretations
    where created_at < now() - make_interval(days => ${CACHE_DAYS})`);
  return { query, by: 'model' };
}
