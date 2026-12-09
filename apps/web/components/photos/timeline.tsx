'use client';

import type { TimelineIndex } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScanPanel } from '@/components/scan-panel';
import { useShowRejected } from '@/components/prefs';
import { useLibraryVersion } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { formatDay } from '@/lib/dates';
import * as sel from '@/lib/selection';
import { HEADER_HEIGHT, movePosition, rowOf, UNDATED } from '@/lib/timeline-layout';
import { GAP, SizeSlider, useGridSize, useThumbSize } from '@/lib/use-grid-size';
import { useGridSelection } from '@/lib/use-grid-selection';
import { useTimeline } from '@/lib/use-timeline';
import { BulkBar } from './bulk-bar';
import { Scrubber } from './scrubber';
import { ThumbCell } from './thumb-cell';
import { Viewer } from './viewer';

/** The whole library by capture day, newest first, undated last (D5.3). */
export function Timeline() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { showRejected } = useShowRejected();
  const [target, setTarget] = useThumbSize();
  const { columns, cell } = useGridSize(scrollRef, target);
  const [open, setOpen] = useState<number | null>(null);

  const index = useQuery({
    queryKey: ['timeline-index', showRejected],
    queryFn: async (): Promise<TimelineIndex> => {
      const { data, error } = await api.GET('/api/timeline/index', {
        params: { query: { showRejected: showRejected ? 'true' : undefined } },
      });
      if (error || !data) throw new Error('Could not load the timeline');
      return data;
    },
  });

  const tl = useTimeline(index.data, columns, cell, showRejected);
  const rows = tl.layout?.rows ?? [];
  const total = tl.layout?.total ?? 0;

  // Switching "Show rejected" loads a different list.
  const { reset } = tl;
  useEffect(() => reset(), [showRejected, reset]);

  // After edits, reload — but not while the viewer is open, so photos don't move under it.
  const { version } = useLibraryVersion();
  const seenVersion = useRef(version);
  const { refetch } = index;
  useEffect(() => {
    if (open !== null || version === seenVersion.current) return;
    seenVersion.current = version;
    void refetch().then(() => reset());
  }, [version, open, refetch, reset]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => rows[i]!.height,
    overscan: 8,
  });
  useEffect(() => virtualizer.measure(), [tl.layout, virtualizer]);

  const virtualRows = virtualizer.getVirtualItems();
  const firstRow = virtualRows[0]?.index ?? 0;
  const lastRow = virtualRows.at(-1)?.index ?? 0;
  const { ensure } = tl;
  useEffect(() => {
    for (let i = firstRow; i <= lastRow; i++) {
      const r = rows[i];
      if (r) ensure(r.section, r.kind === 'cells' ? r.first : 0);
    }
  }, [firstRow, lastRow, rows, ensure, tl.epoch]);

  const scrollTo = useCallback((top: number) => scrollRef.current?.scrollTo({ top }), []);

  const layout = tl.layout;
  const grid = useGridSelection({
    total,
    idAt: (p) => tl.itemAt(p)?.id,
    ensureRange: tl.ensureRange,
    move: (p, dir) => (layout ? movePosition(layout, p, dir) : p),
    open: setOpen,
    reveal: (p) => {
      const r = layout ? rowOf(layout, p) : null;
      if (r !== null) virtualizer.scrollToIndex(r, { align: 'auto' });
    },
  });

  if (index.isError)
    return (
      <p className="page-message error">Couldn&apos;t load the timeline. Is the API running?</p>
    );

  return (
    <div className="timeline-page">
      <div className="toolbar">
        <span className="muted small">
          {index.data
            ? `${index.data.total.toLocaleString()} photo${index.data.total === 1 ? '' : 's'}`
            : 'Loading…'}
        </span>
        <SizeSlider value={target} onChange={setTarget} />
      </div>
      <div className="timeline-body">
        <div
          className="timeline-scroll"
          ref={scrollRef}
          data-testid="timeline"
          tabIndex={0}
          role="grid"
          aria-multiselectable
          onKeyDown={grid.onKeyDown}
        >
          {index.data && index.data.total === 0 && (
            <div className="empty-library" data-testid="empty-library">
              <h2>No photos yet</h2>
              <p className="muted">
                Scan your photos folder to build the library. Your originals are only read, never
                changed. Photos appear here as the scan finds them.
              </p>
              <ScanPanel />
            </div>
          )}
          {layout && (
            <div className="timeline-canvas" style={{ height: layout.height }}>
              {virtualRows.map((v) => {
                const r = rows[v.index]!;
                const section = layout.sections[r.section]!;
                if (r.kind === 'header') {
                  return (
                    <h3
                      key={v.key}
                      className="day-header"
                      style={{ top: r.top, height: HEADER_HEIGHT }}
                    >
                      {section.key === UNDATED ? 'Undated' : formatDay(section.key)}
                      <span className="muted small">· {section.count.toLocaleString()}</span>
                    </h3>
                  );
                }
                const sectionItems = tl.items.get(section.key);
                return (
                  <div key={v.key} className="cell-row" style={{ top: r.top, gap: GAP }}>
                    {Array.from({ length: r.count }, (_, i) => {
                      const offset = r.first + i;
                      const p = section.start + offset;
                      const item = sectionItems?.[offset];
                      return (
                        <ThumbCell
                          key={offset}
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
          )}
        </div>
        {layout && layout.months.length > 1 && (
          <Scrubber layout={layout} scrollRef={scrollRef} onJump={scrollTo} />
        )}
      </div>
      {grid.selecting && (
        <BulkBar
          count={sel.count(grid.selection, total)}
          selection={sel.toRequest(grid.selection, { view: 'timeline', showRejected })}
          onClear={grid.clear}
        />
      )}
      {open !== null && layout && (
        <Viewer
          total={total}
          start={open}
          itemAt={tl.itemAt}
          ensurePosition={tl.ensurePosition}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
