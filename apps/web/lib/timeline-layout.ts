/**
 * Timeline layout from per-day counts alone (D5.3): every row's position is known before any
 * item is loaded, so the scroll height is exact, the scrubber can jump anywhere, and only the
 * items near the viewport are fetched.
 */

export const UNDATED = 'undated';

export interface Section {
  /** 'YYYY-MM-DD', or UNDATED for the undated section. */
  key: string;
  count: number;
  /** Global position (timeline order) of the section's first item. */
  start: number;
}

export type Row =
  | { kind: 'header'; section: number; top: number; height: number }
  | { kind: 'cells'; section: number; first: number; count: number; top: number; height: number };

export interface Chunk {
  id: string;
  /** Inclusive range of sections; dated chunks are fetched by day range. */
  fromSection: number;
  toSection: number;
  /** Undated chunks are fetched by offset within the undated section. */
  undatedOffset?: number;
  undatedLimit?: number;
}

export interface Layout {
  sections: Section[];
  rows: Row[];
  height: number;
  total: number;
  /** First row of each month, for the scrubber: 'YYYY-MM' → top. */
  months: { key: string; top: number; year: string }[];
  chunks: Chunk[];
  /** Chunk index per section (dated) — undated sections map by offset via chunkFor(). */
  sectionChunk: number[];
  /** Index in `rows` of each section's header row. */
  sectionHeaderRow: number[];
  columns: number;
}

export const HEADER_HEIGHT = 44;
const CHUNK_TARGET = 400;
const UNDATED_CHUNK = 500;

export function buildLayout(
  days: [string, number][],
  undated: number,
  columns: number,
  cell: number,
  gap = 4,
): Layout {
  const cols = Math.max(1, columns);
  const sections: Section[] = [];
  let position = 0;
  for (const [key, count] of days) {
    sections.push({ key, count, start: position });
    position += count;
  }
  if (undated > 0) sections.push({ key: UNDATED, count: undated, start: position });
  const total = position + undated;

  const rows: Row[] = [];
  const months: Layout['months'] = [];
  const rowHeight = cell + gap;
  const sectionHeaderRow: number[] = [];
  let top = 0;
  sections.forEach((s, i) => {
    sectionHeaderRow.push(rows.length);
    const month = s.key === UNDATED ? UNDATED : s.key.slice(0, 7);
    if (months.at(-1)?.key !== month) {
      months.push({ key: month, top, year: s.key === UNDATED ? UNDATED : s.key.slice(0, 4) });
    }
    rows.push({ kind: 'header', section: i, top, height: HEADER_HEIGHT });
    top += HEADER_HEIGHT;
    for (let first = 0; first < s.count; first += cols) {
      rows.push({
        kind: 'cells',
        section: i,
        first,
        count: Math.min(cols, s.count - first),
        top,
        height: rowHeight,
      });
      top += rowHeight;
    }
  });

  // Group whole days into chunks of about CHUNK_TARGET items; undated by offset.
  const chunks: Chunk[] = [];
  const sectionChunk: number[] = [];
  let open: { from: number; size: number } | null = null;
  const close = (to: number) => {
    if (!open) return;
    chunks.push({
      id: `d:${sections[open.from]!.key}:${sections[to]!.key}`,
      fromSection: open.from,
      toSection: to,
    });
    open = null;
  };
  sections.forEach((s, i) => {
    if (s.key === UNDATED) return;
    if (open && open.size + s.count > CHUNK_TARGET) close(i - 1);
    open ??= { from: i, size: 0 };
    open.size += s.count;
    sectionChunk[i] = chunks.length;
  });
  const lastDated = sections.findLastIndex((s) => s.key !== UNDATED);
  if (lastDated >= 0) close(lastDated);
  const undatedIdx = sections.findIndex((s) => s.key === UNDATED);
  if (undatedIdx >= 0) {
    for (let off = 0; off < undated; off += UNDATED_CHUNK) {
      chunks.push({
        id: `u:${off}`,
        fromSection: undatedIdx,
        toSection: undatedIdx,
        undatedOffset: off,
        undatedLimit: UNDATED_CHUNK,
      });
    }
  }

  return {
    sections,
    rows,
    height: top,
    total,
    months,
    chunks,
    sectionChunk,
    sectionHeaderRow,
    columns: cols,
  };
}

/** The chunk holding item `offset` of section `section`. */
export function chunkFor(layout: Layout, section: number, offset: number): number {
  const s = layout.sections[section]!;
  if (s.key !== UNDATED) return layout.sectionChunk[section]!;
  const firstUndated = layout.chunks.findIndex((c) => c.undatedOffset !== undefined);
  return firstUndated + Math.floor(offset / UNDATED_CHUNK);
}

/** Section and offset of a global position (binary search). */
export function locate(
  layout: Layout,
  position: number,
): { section: number; offset: number } | null {
  if (position < 0 || position >= layout.total) return null;
  let lo = 0;
  let hi = layout.sections.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.sections[mid]!.start <= position) lo = mid;
    else hi = mid - 1;
  }
  return { section: lo, offset: position - layout.sections[lo]!.start };
}

/** Index of the first row at or below a scroll offset. */
export function rowAt(layout: Layout, offset: number): number {
  let lo = 0;
  let hi = layout.rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.rows[mid]!.top <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Row index holding a global position. */
export function rowOf(layout: Layout, position: number): number | null {
  const loc = locate(layout, position);
  if (!loc) return null;
  return layout.sectionHeaderRow[loc.section]! + 1 + Math.floor(loc.offset / layout.columns);
}

/**
 * Keyboard movement in the timeline grid: left/right by one, up/down to the same column in the
 * previous or next row of cells (crossing day headers).
 */
export function movePosition(
  layout: Layout,
  position: number,
  dir: 'left' | 'right' | 'up' | 'down',
): number {
  const clamp = (p: number) => Math.max(0, Math.min(layout.total - 1, p));
  if (dir === 'left') return clamp(position - 1);
  if (dir === 'right') return clamp(position + 1);
  const r = rowOf(layout, position);
  if (r === null) return position;
  const row = layout.rows[r]!;
  if (row.kind !== 'cells') return position;
  const col = locate(layout, position)!.offset - row.first;
  const step = dir === 'up' ? -1 : 1;
  for (let i = r + step; i >= 0 && i < layout.rows.length; i += step) {
    const t = layout.rows[i]!;
    if (t.kind !== 'cells') continue;
    return layout.sections[t.section]!.start + t.first + Math.min(col, t.count - 1);
  }
  return position;
}
