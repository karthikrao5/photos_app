/**
 * The search language (D5.4), shared by the API (to build SQL) and the web app (for chips and
 * autocomplete). Documented in docs/search.md; smart albums will reuse it (D5.5), so keep it
 * backwards compatible.
 *
 * Parsing never fails: anything that isn't a valid filter is kept as plain text.
 */

export type ValueField = 'tag' | 'person' | 'album' | 'folder' | 'camera' | 'place' | 'category';
export type Flag = 'fav' | 'rejected' | 'inbox' | 'missing' | 'undated' | 'location';

export type SearchFilter =
  | { kind: 'value'; field: ValueField; value: string; negate: boolean; raw: string }
  | { kind: 'flag'; flag: Flag; negate: boolean; raw: string }
  /** Local calendar dates, inclusive; either end may be open. */
  | { kind: 'date'; from: string | null; to: string | null; negate: boolean; raw: string }
  /**
   * Ranking chips (ADR-0016, D16.4, D16.5): they order results by how well photos match and
   * don't narrow them. `shows:"dog on a beach"` is a description; `similar:<item id>` is
   * More like this.
   */
  | { kind: 'shows'; text: string; negate: false; raw: string }
  | { kind: 'similar'; itemId: string; negate: false; raw: string };

export interface SearchTerm {
  value: string;
  negate: boolean;
  raw: string;
}

export interface SearchQuery {
  terms: SearchTerm[];
  filters: SearchFilter[];
}

const VALUE_FIELDS: Record<string, ValueField> = {
  tag: 'tag',
  person: 'person',
  people: 'person',
  album: 'album',
  folder: 'folder',
  camera: 'camera',
  place: 'place',
  category: 'category',
};

const FLAGS: Record<string, Flag> = {
  fav: 'fav',
  favorite: 'fav',
  favourite: 'fav',
  rejected: 'rejected',
  inbox: 'inbox',
  missing: 'missing',
  undated: 'undated',
};

/** Fields whose values autocomplete from existing names. */
export const SUGGEST_FIELDS = ['tag', 'person', 'album', 'category', 'place'] as const;
export type SuggestField = (typeof SUGGEST_FIELDS)[number];

interface Token {
  negate: boolean;
  key: string | null;
  value: string;
  quoted: boolean;
  raw: string;
}

/** Splits on whitespace, honoring "double quotes" (in a value or around a whole term). */
export function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    while (i < n && /\s/.test(input[i]!)) i++;
    if (i >= n) break;
    const start = i;
    let negate = false;
    if (input[i] === '-' && i + 1 < n && !/\s/.test(input[i + 1]!)) {
      negate = true;
      i++;
    }
    let key: string | null = null;
    const m = /^([a-zA-Z]+):/.exec(input.slice(i));
    if (m) {
      key = m[1]!.toLowerCase();
      i += m[0].length;
    }
    let value = '';
    let quoted = false;
    if (input[i] === '"') {
      quoted = true;
      const close = input.indexOf('"', i + 1);
      const end = close === -1 ? n : close;
      value = input.slice(i + 1, end);
      i = close === -1 ? n : close + 1;
      // Anything glued after the closing quote belongs to the same token.
      while (i < n && !/\s/.test(input[i]!)) value += input[i++];
    } else {
      while (i < n && !/\s/.test(input[i]!)) value += input[i++];
    }
    out.push({ negate, key, value, quoted, raw: input.slice(start, i) });
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const pad = (v: number) => String(v).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** `2024`, `2024-06` or `2024-06-15` → its first and last day; null if not a date. */
export function dateBounds(s: string): { from: string; to: string } | null {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]);
  if (y < 1800 || y > 2200) return null;
  if (!m[2]) return { from: `${y}-01-01`, to: `${y}-12-31` };
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  if (!m[3]) return { from: `${y}-${pad(mo)}-01`, to: `${y}-${pad(mo)}-${pad(daysIn(y, mo))}` };
  const d = Number(m[3]);
  if (d < 1 || d > daysIn(y, mo)) return null;
  const day = `${y}-${pad(mo)}-${pad(d)}`;
  return { from: day, to: day };
}

/** `2024`, `2024-06`, `2024-01..2024-03`, `2020..`, `..2019-06`. */
export function parseDateValue(v: string): { from: string | null; to: string | null } | null {
  if (v.includes('..')) {
    const [a, b, ...rest] = v.split('..');
    if (rest.length) return null;
    const lo = a ? dateBounds(a) : null;
    const hi = b ? dateBounds(b) : null;
    if ((a && !lo) || (b && !hi) || (!lo && !hi)) return null;
    const from = lo?.from ?? null;
    const to = hi?.to ?? null;
    if (from && to && from > to) return null;
    return { from, to };
  }
  return dateBounds(v);
}

export function parseSearch(input: string): SearchQuery {
  const terms: SearchTerm[] = [];
  const filters: SearchFilter[] = [];
  for (const t of tokenize(input)) {
    const asText = () => {
      const value = (t.key ? `${t.key}:${t.value}` : t.value).trim();
      if (value) terms.push({ value, negate: t.negate, raw: t.raw });
    };
    if (t.key) {
      const field = VALUE_FIELDS[t.key];
      if (field) {
        const value = t.value.trim();
        if (value) filters.push({ kind: 'value', field, value, negate: t.negate, raw: t.raw });
        // An empty value (`tag:` while typing) is neither a filter nor text.
        continue;
      }
      if (t.key === 'shows') {
        const text = t.value.trim();
        if (text) filters.push({ kind: 'shows', text, negate: false, raw: t.raw });
        continue;
      }
      if (t.key === 'similar') {
        const id = t.value.trim().toLowerCase();
        if (UUID.test(id)) {
          filters.push({ kind: 'similar', itemId: id, negate: false, raw: t.raw });
          continue;
        }
        if (!id) continue;
      }
      if (t.key === 'date') {
        const d = parseDateValue(t.value);
        if (d) {
          filters.push({ kind: 'date', ...d, negate: t.negate, raw: t.raw });
          continue;
        }
        if (!t.value) continue;
      }
      if ((t.key === 'is' || t.key === 'has') && !t.quoted) {
        const flag =
          t.key === 'has'
            ? t.value.toLowerCase() === 'location'
              ? 'location'
              : null
            : FLAGS[t.value.toLowerCase()];
        if (flag) {
          filters.push({ kind: 'flag', flag, negate: t.negate, raw: t.raw });
          continue;
        }
      }
      asText();
      continue;
    }
    const flag = !t.quoted ? FLAGS[t.value.toLowerCase()] : undefined;
    if (flag) filters.push({ kind: 'flag', flag, negate: t.negate, raw: t.raw });
    else asText();
  }
  return { terms, filters };
}

/** Quotes a value when it needs it, for building filter text (`album:"Japan 2024"`). */
export function quoteValue(v: string): string {
  return /[\s"]/.test(v) || v === '' ? `"${v.replace(/"/g, '')}"` : v;
}

/** Human label for a chip. */
export function describeFilter(f: SearchFilter): string {
  const not = f.negate ? 'not ' : '';
  switch (f.kind) {
    case 'value':
      return `${not}${f.field}: ${f.value}`;
    case 'flag':
      return `${not}${{ fav: 'favorites', rejected: 'rejected', inbox: 'in Inbox', missing: 'missing', undated: 'undated', location: 'has location' }[f.flag]}`;
    case 'shows':
      return `shows: ${f.text}`;
    case 'similar':
      return 'more like this photo';
    case 'date': {
      // Show the dates as typed ("2024", "2024-01..2024-03"), not their expanded bounds.
      const typed = f.raw.replace(/^-?date:/i, '').replace(/"/g, '');
      const [a, b] = typed.split('..');
      if (b === undefined) return `${not}date: ${a}`;
      if (a && b) return `${not}date: ${a} – ${b}`;
      return a ? `${not}date: from ${a}` : `${not}date: until ${b}`;
    }
  }
}

/**
 * Whether typed text is a sentence to interpret (ADR-0016, D16.4; plan A10): three or more
 * words that aren't typed filters.
 */
export function isSentence(input: string): boolean {
  return parseSearch(input).terms.filter((t) => !t.negate).length >= 3;
}

/** Whether results are ordered by match instead of date ("Best matches"). */
export function isRanked(q: SearchQuery): boolean {
  return q.filters.some((f) => f.kind === 'shows' || f.kind === 'similar');
}

/** Whether a query asks for rejected items explicitly (then they're shown regardless of the switch). */
export function wantsRejected(q: SearchQuery): boolean {
  return q.filters.some((f) => f.kind === 'flag' && f.flag === 'rejected' && !f.negate);
}
