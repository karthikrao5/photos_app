'use client';

import type { GridItem, TimelineIndex } from '@photos/shared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { api } from './browser-api';
import { buildLayout, chunkFor, type Layout, locate, UNDATED } from './timeline-layout';

/**
 * Items for the timeline, loaded a chunk (a few hundred items, whole days) at a time as they
 * come near the viewport. Positions are known up front from the per-day index.
 */
export function useTimeline(index: TimelineIndex | undefined, columns: number, cell: number) {
  const layout = useMemo<Layout | null>(
    () =>
      index
        ? buildLayout(
            index.days.map((d) => [d.day, d.count]),
            index.undated,
            columns,
            cell,
          )
        : null,
    [index, columns, cell],
  );
  // Items per section (by section key, so a relayout for a new width keeps them).
  const [items, setItems] = useState<Map<string, (GridItem | undefined)[]>>(() => new Map());
  const requested = useRef(new Set<string>());

  const sectionIndex = useMemo(() => {
    const m = new Map<string, number>();
    layout?.sections.forEach((s, i) => m.set(s.key, i));
    return m;
  }, [layout]);

  const loadChunk = useCallback(
    async (chunkIdx: number) => {
      if (!layout) return;
      const chunk = layout.chunks[chunkIdx];
      if (!chunk || requested.current.has(chunk.id)) return;
      requested.current.add(chunk.id);
      try {
        if (chunk.undatedOffset !== undefined) {
          const { data } = await api.GET('/api/timeline/undated', {
            params: { query: { offset: chunk.undatedOffset, limit: chunk.undatedLimit } },
          });
          if (!data) throw new Error('load failed');
          const offset = chunk.undatedOffset;
          setItems((prev) => {
            const next = new Map(prev);
            const arr = [...(next.get(UNDATED) ?? [])];
            data.items.forEach((it, i) => (arr[offset + i] = it));
            next.set(UNDATED, arr);
            return next;
          });
        } else {
          const from = layout.sections[chunk.fromSection]!.key;
          const to = layout.sections[chunk.toSection]!.key;
          const { data } = await api.GET('/api/timeline/days', { params: { query: { from, to } } });
          if (!data) throw new Error('load failed');
          setItems((prev) => {
            const next = new Map(prev);
            const byDay = new Map<string, GridItem[]>();
            for (const it of data.items) {
              const k = it.localDate!;
              if (!byDay.has(k)) byDay.set(k, []);
              byDay.get(k)!.push(it);
            }
            for (let s = chunk.fromSection; s <= chunk.toSection; s++) {
              const key = layout.sections[s]!.key;
              next.set(key, byDay.get(key) ?? []);
            }
            return next;
          });
        }
      } catch {
        requested.current.delete(chunk.id); // retry next time it's needed
      }
    },
    [layout],
  );

  /** Make sure the items of these sections (and offsets within them) are loading. */
  const ensure = useCallback(
    (section: number, offset = 0) => {
      if (!layout || section < 0 || section >= layout.sections.length) return;
      void loadChunk(chunkFor(layout, section, offset));
    },
    [layout, loadChunk],
  );

  const itemAt = useCallback(
    (position: number): GridItem | undefined => {
      if (!layout) return undefined;
      const loc = locate(layout, position);
      if (!loc) return undefined;
      return items.get(layout.sections[loc.section]!.key)?.[loc.offset];
    },
    [layout, items],
  );

  const ensurePosition = useCallback(
    (position: number) => {
      if (!layout) return;
      const loc = locate(layout, position);
      if (loc) ensure(loc.section, loc.offset);
    },
    [layout, ensure],
  );

  const reset = useCallback(() => {
    requested.current.clear();
    setItems(new Map());
  }, []);

  return { layout, items, sectionIndex, ensure, ensurePosition, itemAt, reset };
}
