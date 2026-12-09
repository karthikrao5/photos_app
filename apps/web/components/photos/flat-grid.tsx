'use client';

import { useVirtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useShowRejected } from '@/components/prefs';
import { useLibraryVersion } from '@/components/toasts';
import * as sel from '@/lib/selection';
import { type FlatQuery, useFlatList } from '@/lib/use-flat-list';
import { GAP, SizeSlider, useGridSize, useThumbSize } from '@/lib/use-grid-size';
import { type Direction, useGridSelection } from '@/lib/use-grid-selection';
import { BulkBar } from './bulk-bar';
import { ThumbCell } from './thumb-cell';
import { Viewer } from './viewer';

/** A uniform grid over a flat list (Inbox, Trash; albums, folders and search reuse it). */
export function FlatGrid({
  query,
  title,
  empty,
  actions,
  above,
}: {
  query: FlatQuery;
  title: ReactNode;
  empty: ReactNode;
  actions?: (ctx: { total: number }) => ReactNode;
  /** Shown between the toolbar and the grid (e.g. subfolders). */
  above?: ReactNode;
}) {
  const { view } = query;
  const scrollRef = useRef<HTMLDivElement>(null);
  const { showRejected } = useShowRejected();
  const list = useFlatList(query, showRejected);
  const total = list.total ?? 0;
  const [target, setTarget] = useThumbSize();
  const { columns, cell } = useGridSize(scrollRef, target);
  const [open, setOpen] = useState<number | null>(null);
  const rowCount = Math.ceil(total / columns);

  const canvasRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useEffect(() => {
    const c = canvasRef.current;
    if (c) setScrollMargin(c.offsetTop);
  });
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => cell + GAP,
    overscan: 6,
    scrollMargin,
  });
  useEffect(() => virtualizer.measure(), [cell, columns, virtualizer]);
  const vrows = virtualizer.getVirtualItems();
  const first = vrows[0]?.index ?? 0;
  const last = vrows.at(-1)?.index ?? 0;
  const { ensurePosition } = list;
  useEffect(() => {
    if (total === 0) return;
    ensurePosition(first * columns);
    ensurePosition(Math.min(total - 1, (last + 1) * columns - 1));
  }, [first, last, columns, total, ensurePosition, list.epoch]);

  // Reload after edits once the viewer is closed.
  const { version } = useLibraryVersion();
  const seen = useRef(version);
  const { reset } = list;
  useEffect(() => {
    if (open !== null || version === seen.current) return;
    seen.current = version;
    reset();
  }, [version, open, reset]);

  const move = useCallback(
    (p: number, dir: Direction) => {
      const d = { left: -1, right: 1, up: -columns, down: columns }[dir];
      return Math.max(0, Math.min(total - 1, p + d));
    },
    [columns, total],
  );
  const grid = useGridSelection({
    total,
    idAt: (p) => list.itemAt(p)?.id,
    ensureRange: list.ensureRange,
    move,
    open: setOpen,
    reveal: (p) => virtualizer.scrollToIndex(Math.floor(p / columns), { align: 'auto' }),
  });
  const count = sel.count(grid.selection, total);

  return (
    <div className="timeline-page">
      <div className="toolbar">
        <span className="row tight">
          {typeof title === 'string' ? <h1 className="page-title">{title}</h1> : title}
          <span className="muted small" data-testid="list-total">
            {list.total === null
              ? 'Loading…'
              : `${total.toLocaleString()} photo${total === 1 ? '' : 's'}`}
          </span>
        </span>
        <span className="row tight">
          {actions?.({ total })}
          <SizeSlider value={target} onChange={setTarget} />
        </span>
      </div>
      <div className="timeline-body">
        <div
          className="timeline-scroll"
          ref={scrollRef}
          tabIndex={0}
          role="grid"
          aria-multiselectable
          onKeyDown={grid.onKeyDown}
          data-testid={`grid-${view}`}
        >
          {above}
          {list.total === 0 && <div className="page-message muted">{empty}</div>}
          <div
            className="timeline-canvas"
            style={{ height: rowCount * (cell + GAP) + 8 }}
            ref={canvasRef}
          >
            {vrows.map((v) => {
              const start = v.index * columns;
              const n = Math.min(columns, total - start);
              return (
                <div
                  key={v.key}
                  className="cell-row"
                  style={{ top: v.start - (virtualizer.options.scrollMargin ?? 0) + 8, gap: GAP }}
                >
                  {Array.from({ length: n }, (_, i) => {
                    const p = start + i;
                    const item = list.itemAt(p);
                    return (
                      <ThumbCell
                        key={p}
                        item={item}
                        size={cell}
                        selected={!!item && sel.isSelected(grid.selection, item.id)}
                        focused={grid.focus === p}
                        selecting={grid.selecting}
                        onClick={(e) => item && grid.onCellClick(p, item.id, e)}
                        onCheck={(e) => item && grid.onCheck(p, item.id, e)}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {grid.selecting && (
        <BulkBar
          count={count}
          selection={sel.toRequest(grid.selection, { ...query, showRejected })}
          inTrash={view === 'trash'}
          albumId={query.view === 'album' ? query.albumId : undefined}
          singleId={
            grid.selection.mode === 'ids' && grid.selection.ids.size === 1
              ? [...grid.selection.ids][0]
              : undefined
          }
          onClear={grid.clear}
        />
      )}
      {open !== null && (
        <Viewer
          total={total}
          start={open}
          itemAt={list.itemAt}
          ensurePosition={list.ensurePosition}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
