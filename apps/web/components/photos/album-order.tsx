'use client';

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { GridItem } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useShowRejected } from '@/components/prefs';
import { api } from '@/lib/browser-api';
import { useEdit } from '@/lib/use-edit';
import { useLibrary } from '@/lib/use-library';

const MAX = 2000;

/**
 * Drag-to-reorder for an album (D5.1). Each drop is one undoable move that rewrites only the
 * moved photo's position. Not virtualized, so it loads up to MAX photos.
 */
export function AlbumOrder({
  albumId,
  header,
  actions,
  onSaving,
}: {
  albumId: string;
  header: ReactNode;
  actions: ReactNode;
  /** Number of moves still being saved, so "Done" can wait for them. */
  onSaving: (pending: number) => void;
}) {
  const pending = useRef(0);
  const { showRejected } = useShowRejected();
  const { edit } = useEdit();
  const list = useQuery({
    queryKey: ['album-order', albumId, showRejected],
    queryFn: async (): Promise<{ items: GridItem[]; total: number }> => {
      const { data } = await api.GET('/api/lists/{view}', {
        params: {
          path: { view: 'album' },
          query: { albumId, limit: 1000, showRejected: showRejected ? 'true' : undefined },
        },
      });
      const items = data?.items ?? [];
      const total = data?.total ?? 0;
      for (let offset = 1000; offset < Math.min(total, MAX); offset += 1000) {
        const more = await api.GET('/api/lists/{view}', {
          params: {
            path: { view: 'album' },
            query: {
              albumId,
              offset,
              limit: 1000,
              showRejected: showRejected ? 'true' : undefined,
            },
          },
        });
        items.push(...(more.data?.items ?? []));
      }
      return { items, total };
    },
  });
  const [order, setOrder] = useState<GridItem[]>([]);
  useEffect(() => setOrder(list.data?.items ?? []), [list.data]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = order.findIndex((i) => i.id === active.id);
    const to = order.findIndex((i) => i.id === over.id);
    const next = arrayMove(order, from, to);
    const prev = order;
    setOrder(next);
    const itemId = String(active.id);
    const afterItemId = to === 0 ? null : next[to - 1]!.id;
    onSaving(++pending.current);
    const res = await edit(
      [itemId],
      { moveInAlbum: { albumId, itemId, afterItemId } },
      { quiet: true },
    );
    onSaving(--pending.current);
    if (!res) setOrder(prev);
  };

  return (
    <div className="timeline-page reorder-page">
      <div className="toolbar">
        {header}
        <span className="row tight">{actions}</span>
      </div>
      <p className="muted small reorder-hint">
        Drag photos to reorder, or focus one and use Space then the arrow keys. Each move can be
        undone.
        {list.data &&
          list.data.total > MAX &&
          ` Only the first ${MAX.toLocaleString()} photos are shown.`}
      </p>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={(e) => void onDragEnd(e)}
      >
        <SortableContext items={order.map((i) => i.id)} strategy={rectSortingStrategy}>
          <ul className="reorder-grid" data-testid="reorder-grid">
            {order.map((it) => (
              <SortableThumb key={it.id} item={it} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  );
}

function SortableThumb({ item }: { item: GridItem }) {
  const lib = useLibrary();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
  });
  return (
    <li
      ref={setNodeRef}
      className={`reorder-cell${isDragging ? ' dragging' : ''}${item.trashed ? ' is-trashed' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-item={item.id}
      {...attributes}
      {...listeners}
    >
      {item.hash && <img src={lib.thumb(item.hash)} alt="" draggable={false} />}
    </li>
  );
}
