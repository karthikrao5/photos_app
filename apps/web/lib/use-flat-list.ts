'use client';

import type { GridItem, ListQuery } from '@photos/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './browser-api';

const PAGE = 500;

/** A flat list (Inbox, Trash, …) loaded a page at a time as positions are needed. */
export type FlatQuery = Exclude<ListQuery, { view: 'timeline' }>;

export function useFlatList(query: FlatQuery, showRejected: boolean) {
  const { view } = query;
  const albumId = query.view === 'album' ? query.albumId : undefined;
  const folderId = query.view === 'folder' ? query.folderId : undefined;
  const q = query.view === 'search' ? query.q : undefined;
  const [total, setTotal] = useState<number | null>(null);
  const [items, setItems] = useState<(GridItem | undefined)[]>([]);
  const requested = useRef(new Map<number, Promise<void>>());
  const generation = useRef(0);
  const [epoch, setEpoch] = useState(0);

  const loadPage = useCallback(
    (page: number): Promise<void> => {
      const existing = requested.current.get(page);
      if (existing) return existing;
      const gen = generation.current;
      const p = (async () => {
        const { data } = await api.GET('/api/lists/{view}', {
          params: {
            path: { view },
            query: {
              offset: page * PAGE,
              limit: PAGE,
              showRejected: showRejected ? 'true' : undefined,
              albumId,
              folderId,
              q,
            },
          },
        });
        if (!data || gen !== generation.current) {
          requested.current.delete(page);
          return;
        }
        setTotal(data.total);
        setItems((prev) => {
          const next = prev.slice();
          data.items.forEach((it, i) => (next[page * PAGE + i] = it));
          return next;
        });
      })();
      requested.current.set(page, p);
      return p;
    },
    [view, showRejected, albumId, folderId, q],
  );

  const reset = useCallback(() => {
    generation.current++;
    requested.current.clear();
    setItems([]);
    setEpoch((e) => e + 1);
    void loadPage(0);
  }, [loadPage]);

  useEffect(() => {
    reset();
  }, [reset]);

  const ensurePosition = useCallback(
    (p: number) => void loadPage(Math.floor(p / PAGE)),
    [loadPage],
  );
  const ensureRange = useCallback(
    async (from: number, to: number) => {
      const [a, b] = from <= to ? [from, to] : [to, from];
      const pages = [];
      for (let pg = Math.floor(a / PAGE); pg <= Math.floor(b / PAGE); pg++)
        pages.push(loadPage(pg));
      await Promise.all(pages);
    },
    [loadPage],
  );
  const itemAt = useCallback((p: number) => items[p], [items]);

  return { total, items, epoch, itemAt, ensurePosition, ensureRange, reset };
}
