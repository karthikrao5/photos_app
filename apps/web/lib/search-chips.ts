import { parseSearch, SUGGEST_FIELDS, type SuggestField, tokenize } from '@photos/shared';

/** Splits a query into finished filters (chips) and the rest (still in the text box). */
export function splitQuery(q: string): { chips: string[]; text: string } {
  const endsOpen = !/\s$/.test(q);
  const tokens = tokenize(q);
  const chips: string[] = [];
  const rest: string[] = [];
  tokens.forEach((t, i) => {
    const last = i === tokens.length - 1;
    const unbalanced = (t.raw.match(/"/g)?.length ?? 0) % 2 === 1;
    const complete = !(last && endsOpen) && !unbalanced;
    if (complete && parseSearch(t.raw).filters.length === 1) chips.push(t.raw);
    else rest.push(t.raw);
  });
  const joined = rest.join(' ');
  const text = joined + (rest.length && !endsOpen && !/\s$/.test(joined) ? ' ' : '');
  return { chips, text };
}

export const compose = (chips: string[], text: string) =>
  [...chips, text.trim()].filter(Boolean).join(' ');

/** The token being typed, if it's a filter whose values autocomplete (tag:, person:, album:). */
export function activeSuggest(
  text: string,
): { field: SuggestField; prefix: string; raw: string } | null {
  if (/\s$/.test(text)) return null;
  const last = tokenize(text).at(-1);
  if (!last?.key) return null;
  const field = (
    {
      tag: 'tag',
      person: 'person',
      people: 'person',
      album: 'album',
      category: 'category',
      place: 'place',
    } as const
  )[last.key as 'tag'];
  if (!field || !SUGGEST_FIELDS.includes(field)) return null;
  return { field, prefix: last.value, raw: last.raw };
}
