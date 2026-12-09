/**
 * Grid selection (D4.3). Either explicit ids, or "everything in this list except these" after
 * Select all — so selecting 40,000 items stays instant and the server resolves the query.
 * Immutable: every operation returns a new value.
 */
export type SelectionState =
  { mode: 'ids'; ids: ReadonlySet<string> } | { mode: 'all'; exclude: ReadonlySet<string> };

export const EMPTY: SelectionState = { mode: 'ids', ids: new Set() };

export function isSelected(s: SelectionState, id: string): boolean {
  return s.mode === 'ids' ? s.ids.has(id) : !s.exclude.has(id);
}

export function count(s: SelectionState, total: number): number {
  return s.mode === 'ids' ? s.ids.size : Math.max(0, total - s.exclude.size);
}

export function isEmpty(s: SelectionState, total: number): boolean {
  return count(s, total) === 0;
}

export function toggle(s: SelectionState, id: string): SelectionState {
  if (s.mode === 'ids') {
    const ids = new Set(s.ids);
    if (!ids.delete(id)) ids.add(id);
    return { mode: 'ids', ids };
  }
  const exclude = new Set(s.exclude);
  if (!exclude.delete(id)) exclude.add(id);
  return { mode: 'all', exclude };
}

/** Select (or, with `on = false`, deselect) a set of ids, e.g. a Shift-click range. */
export function setMany(s: SelectionState, ids: Iterable<string>, on = true): SelectionState {
  if (s.mode === 'ids') {
    const next = new Set(s.ids);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    return { mode: 'ids', ids: next };
  }
  const exclude = new Set(s.exclude);
  for (const id of ids) on ? exclude.delete(id) : exclude.add(id);
  return { mode: 'all', exclude };
}

export function only(id: string): SelectionState {
  return { mode: 'ids', ids: new Set([id]) };
}

export function all(): SelectionState {
  return { mode: 'all', exclude: new Set() };
}

/** Ids of the positions between two positions (inclusive), skipping any not loaded yet. */
export function rangeIds(
  from: number,
  to: number,
  idAt: (position: number) => string | undefined,
): string[] {
  const out: string[] = [];
  const [a, b] = from <= to ? [from, to] : [to, from];
  for (let p = a; p <= b; p++) {
    const id = idAt(p);
    if (id) out.push(id);
  }
  return out;
}

export interface ListQueryRef {
  view: 'timeline' | 'inbox' | 'trash';
  showRejected?: boolean;
}

/** The request body form of a selection. */
export function toRequest(
  s: SelectionState,
  query: ListQueryRef,
): { ids: string[] } | { query: ListQueryRef; exclude: string[] } {
  return s.mode === 'ids' ? { ids: [...s.ids] } : { query, exclude: [...s.exclude] };
}
