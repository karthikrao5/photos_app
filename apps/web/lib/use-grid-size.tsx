'use client';

import { type RefObject, useEffect, useLayoutEffect, useState } from 'react';

export const GAP = 4;
const SIZE_KEY = 'photos.thumbSize';

/** Thumbnail size slider value (R7), saved per browser. */
export function useThumbSize(): [number, (n: number) => void] {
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

/** Columns and cell size that fill the scroll area's width with square cells near `target`. */
export function useGridSize(scrollRef: RefObject<HTMLElement | null>, target: number) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - 48 /* padding + scrubber */));
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRef]);
  const columns = Math.max(1, Math.floor((width + GAP) / (target + GAP)));
  const cell = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : target;
  return { columns, cell };
}

export function SizeSlider({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <label className="small muted size-slider">
      Size
      <input
        type="range"
        min={80}
        max={320}
        step={8}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Thumbnail size"
      />
    </label>
  );
}
