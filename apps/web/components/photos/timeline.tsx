'use client';

import type { TimelineIndex } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLibraryVersion } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { formatDay } from '@/lib/dates';
import { HEADER_HEIGHT, UNDATED } from '@/lib/timeline-layout';
import { useTimeline } from '@/lib/use-timeline';
import { Scrubber } from './scrubber';
import { ThumbCell } from './thumb-cell';
import { Viewer } from './viewer';

const GAP = 4;
const SIZE_KEY = 'photos.thumbSize';

function useThumbSize(): [number, (n: number) => void] {
  const [size, setSize] = useState(160);
  useEffect(() => {
    const saved = Number(localStorage.getItem(SIZE_KEY));
    if (saved >= 80 && saved <= 320) setSize(saved);
  }, []);
  return [
    size,
    (n) => {
      setSize(n);
      localStorage.setItem(SIZE_KEY, String(n));
    },
  ];
}

/** The whole library by capture day, newest first, undated last (D5.3). */
export function Timeline() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [target, setTarget] = useThumbSize();
  const [open, setOpen] = useState<number | null>(null);

  const index = useQuery({
    queryKey: ['timeline-index'],
    queryFn: async (): Promise<TimelineIndex> => {
      const { data, error } = await api.GET('/api/timeline/index');
      if (error || !data) throw new Error('Could not load the timeline');
      return data;
    },
  });

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - 48 /* padding + scrubber */));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const columns = Math.max(1, Math.floor((width + GAP) / (target + GAP)));
  const cell = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : target;
  const tl = useTimeline(index.data, columns, cell);

  // After edits, reload — but not while the viewer is open, so photos don't move under it.
  const { version } = useLibraryVersion();
  const seenVersion = useRef(version);
  const { refetch } = index;
  const { reset } = tl;
  useEffect(() => {
    if (open !== null || version === seenVersion.current) return;
    seenVersion.current = version;
    void refetch().then(() => reset());
  }, [version, open, refetch, reset]);
  const rows = tl.layout?.rows ?? [];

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
  }, [firstRow, lastRow, rows, ensure]);

  const scrollTo = useCallback((top: number) => {
    scrollRef.current?.scrollTo({ top });
  }, []);

  if (index.isError)
    return (
      <p className="page-message error">Couldn&apos;t load the timeline. Is the API running?</p>
    );

  return (
    <div className="timeline-page">
      <div className="toolbar">
        <span className="muted small">
          {index.data ? `${index.data.total.toLocaleString()} photos` : 'Loading…'}
        </span>
        <label className="small muted size-slider">
          Size
          <input
            type="range"
            min={80}
            max={320}
            step={8}
            value={target}
            onChange={(e) => setTarget(Number(e.target.value))}
            aria-label="Thumbnail size"
          />
        </label>
      </div>
      <div className="timeline-body">
        <div className="timeline-scroll" ref={scrollRef} data-testid="timeline">
          {index.data && index.data.total === 0 && (
            <p className="page-message muted">
              No photos yet. Run a scan from the <a href="/status">Status</a> page.
            </p>
          )}
          {tl.layout && (
            <div className="timeline-canvas" style={{ height: tl.layout.height }}>
              {virtualRows.map((v) => {
                const r = rows[v.index]!;
                const section = tl.layout!.sections[r.section]!;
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
                      return (
                        <ThumbCell
                          key={offset}
                          item={sectionItems?.[offset]}
                          size={cell}
                          onOpen={() => setOpen(section.start + offset)}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {tl.layout && tl.layout.months.length > 1 && (
          <Scrubber layout={tl.layout} scrollRef={scrollRef} onJump={scrollTo} />
        )}
      </div>
      {open !== null && tl.layout && (
        <Viewer
          total={tl.layout.total}
          start={open}
          itemAt={tl.itemAt}
          ensurePosition={tl.ensurePosition}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
