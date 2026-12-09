'use client';

import { type RefObject, useEffect, useState } from 'react';
import { formatMonth } from '@/lib/dates';
import { type Layout, UNDATED } from '@/lib/timeline-layout';

/** Month/year scrubber on the right edge: drag or click to jump anywhere (D5.3). */
export function Scrubber({
  layout,
  scrollRef,
  onJump,
}: {
  layout: Layout;
  scrollRef: RefObject<HTMLDivElement | null>;
  onJump: (top: number) => void;
}) {
  const [hover, setHover] = useState<{ y: number; label: string } | null>(null);
  const [pos, setPos] = useState(0);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => setPos(el.scrollTop / Math.max(1, layout.height - el.clientHeight));
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollRef, layout.height]);

  const monthAt = (frac: number) => {
    const offset = frac * layout.height;
    let m = layout.months[0]!;
    for (const x of layout.months) {
      if (x.top <= offset) m = x;
      else break;
    }
    return m;
  };

  const handle = (e: React.PointerEvent<HTMLDivElement>, jump: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const m = monthAt(frac);
    setHover({
      y: e.clientY - rect.top,
      label: m.key === UNDATED ? 'Undated' : formatMonth(m.key),
    });
    if (jump) onJump(m.top);
  };

  // Year labels, skipping any that would overlap the previous one.
  const labels: { top: number; text: string }[] = [];
  let lastYear = '';
  for (const m of layout.months) {
    if (m.year === lastYear) continue;
    lastYear = m.year;
    const top = (m.top / layout.height) * 100;
    if (labels.length && top - labels.at(-1)!.top < 3) continue;
    labels.push({ top, text: m.year === UNDATED ? '?' : m.year });
  }

  return (
    <div
      className="scrubber"
      data-testid="scrubber"
      role="scrollbar"
      aria-orientation="vertical"
      aria-controls="timeline"
      aria-valuenow={Math.round(pos * 100)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        handle(e, true);
      }}
      onPointerMove={(e) => handle(e, dragging)}
      onPointerUp={() => setDragging(false)}
      onPointerLeave={() => !dragging && setHover(null)}
    >
      {labels.map((l) => (
        <span key={l.text + l.top} className="scrubber-year" style={{ top: `${l.top}%` }}>
          {l.text}
        </span>
      ))}
      <span className="scrubber-thumb" style={{ top: `${pos * 100}%` }} />
      {hover && (
        <span className="scrubber-tip" style={{ top: hover.y }}>
          {hover.label}
        </span>
      )}
    </div>
  );
}
