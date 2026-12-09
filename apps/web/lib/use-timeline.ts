'use client';

import type { GridItem, TimelineIndex } from '@photos/shared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { api } from './browser-api';
import { buildLayout, chunkFor, type Layout, locate, UNDATED } from './timeline-layout';

/**
 * Items for the timeline, loaded a chunk (a few hundred items, whole days) at a time as they
 * come near the viewport. Positions are known up front from the per-day index.
 */
export function useTimeline(
  index: TimelineIndex | undefined,
  columns: number,
  cell: number,
  showRejected = false,
) {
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
  const requested = useRef(new Map<string, Promise<void>>());
  /** Bumped by reset(), so views re-request what's on screen even if the layout didn't change. */
  const [epoch, setEpoch] = useState(0);

  const sectionIndex = useMemo(() => {
    const m = new Map<string, number>();
    layout?.sections.forEach((s, i) => m.set(s.key, i));
    return m;
  }, [layout]);

  const loadChunk = useCallback(
    (chunkIdx: number): Promise<void> => {
      if (!layout) return Promise.resolve();
      const chunk = layout.chunks[chunkIdx];
      if (!chunk) return Promise.resolve();
      const inflight = requested.current.get(chunk.id);
      if (inflight) return inflight;
      const p = (async () => {
        try {
          if (chunk.undatedOffset !== undefined) {
            const { data } = await api.GET('/api/timeline/undated', {
              params: {
                query: {
                  offset: chunk.undatedOffset,
                  limit: chunk.undatedLimit,
                  showRejected: showRejected ? 'true' : undefined,
                },
              },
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
            const { data } = await api.GET('/api/timeline/days', {
              params: { query: { from, to, showRejected: showRejected ? 'true' : undefined } },
            });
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
      })();
      requested.current.set(chunk.id, p);
      return p;
    },
    [layout, showRejected],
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

  /** Loads every chunk covering positions from..to (for Shift-click ranges). */
  const ensureRange = useCallback(
    async (from: number, to: number) => {
      if (!layout) return;
      const [a, b] = from <= to ? [from, to] : [to, from];
      const chunks = new Set<number>();
      for (let p = a; p <= b;) {
        const loc = locate(layout, p);
        if (!loc) break;
        chunks.add(chunkFor(layout, loc.section, loc.offset));
        // Jump to the next section, or the next undated chunk.
        const s = layout.sections[loc.section]!;
        p = s.key === 'undated' ? p + 500 - (loc.offset % 500) : s.start + s.count;
      }
      await Promise.all([...chunks].map((c) => loadChunk(c)));
    },
    [layout, loadChunk],
  );

  const reset = useCallback(() => {
    requested.current.clear();
    setItems(new Map());
    setEpoch((e) => e + 1);
  }, []);

  return { layout, items, epoch, sectionIndex, ensure, ensurePosition, ensureRange, itemAt, reset };
}
