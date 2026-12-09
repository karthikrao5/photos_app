'use client';

import { type KeyboardEvent, type MouseEvent, useCallback, useState } from 'react';
import { gridActionFor } from '@/lib/shortcuts';
import * as sel from './selection';

export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * Selection and keyboard handling shared by every grid (D4.3): click opens (or toggles while
 * selecting), Shift-click selects a range, Ctrl/Cmd-click toggles, Ctrl/Cmd-A selects all,
 * arrows move (Shift extends), Space toggles, Enter opens, Esc clears.
 */
export function useGridSelection(opts: {
  total: number;
  idAt: (position: number) => string | undefined;
  ensureRange: (from: number, to: number) => Promise<void>;
  move: (position: number, dir: Direction) => number;
  open: (position: number) => void;
  reveal: (position: number) => void;
}) {
  const { total, idAt, ensureRange, move, open, reveal } = opts;
  const [selection, setSelection] = useState<sel.SelectionState>(sel.EMPTY);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const selecting = !sel.isEmpty(selection, total);

  const selectRange = useCallback(
    async (from: number, to: number) => {
      await ensureRange(from, to);
      setSelection((s) => sel.setMany(s, sel.rangeIds(from, to, idAt)));
    },
    [ensureRange, idAt],
  );

  const onCellClick = useCallback(
    (position: number, id: string, e: MouseEvent) => {
      setFocus(position);
      if (e.shiftKey && anchor !== null) {
        e.preventDefault();
        void selectRange(anchor, position);
        return;
      }
      if (e.metaKey || e.ctrlKey || selecting) {
        setSelection((s) => sel.toggle(s, id));
        setAnchor(position);
        return;
      }
      setAnchor(position);
      open(position);
    },
    [anchor, selecting, selectRange, open],
  );

  /** The checkbox on a cell: always toggles. */
  const onCheck = useCallback((position: number, id: string, e: MouseEvent) => {
    e.stopPropagation();
    setFocus(position);
    setAnchor(position);
    setSelection((s) => sel.toggle(s, id));
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const action = gridActionFor(e);
      if (action === 'selectAll') {
        e.preventDefault();
        setSelection(sel.all());
        return;
      }
      if (action === 'clear') {
        setSelection(sel.EMPTY);
        return;
      }
      if (total === 0 || !action) return;
      const dir: Direction | null =
        action === 'left' || action === 'right' || action === 'up' || action === 'down'
          ? action
          : null;
      if (dir) {
        e.preventDefault();
        const from = focus ?? 0;
        const to = focus === null ? 0 : move(from, dir);
        setFocus(to);
        reveal(to);
        if (e.shiftKey) {
          const a = anchor ?? from;
          setAnchor(a);
          void selectRange(a, to);
        } else setAnchor(to);
        return;
      }
      if (focus === null) return;
      if (action === 'toggle') {
        e.preventDefault();
        const id = idAt(focus);
        if (id) setSelection((s) => sel.toggle(s, id));
      } else if (action === 'open') {
        e.preventDefault();
        open(focus);
      }
    },
    [total, focus, anchor, move, reveal, selectRange, idAt, open],
  );

  const clear = useCallback(() => setSelection(sel.EMPTY), []);

  return { selection, setSelection, selecting, focus, onCellClick, onCheck, onKeyDown, clear };
}
