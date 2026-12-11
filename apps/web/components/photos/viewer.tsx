'use client';

import type { GridItem, ItemDetail } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { viewerActionFor } from '@/lib/shortcuts';
import { api } from '@/lib/browser-api';
import { formatDay } from '@/lib/dates';
import { DetailPanel, describeDate } from './detail-panel';
import { useLibrary } from '@/lib/use-library';

/**
 * Full-screen viewer over any ordered list of items: ← → to step, Esc to close, i for info,
 * swipe on touch screens. Shows the preview; the original only on request (D2.2).
 */
export function Viewer({
  total,
  start,
  itemAt,
  ensurePosition,
  onClose,
}: {
  total: number;
  start: number;
  itemAt: (position: number) => GridItem | undefined;
  ensurePosition: (position: number) => void;
  onClose: () => void;
}) {
  const lib = useLibrary();
  const [pos, setPos] = useState(start);
  const [info, setInfo] = useState(false);
  const [original, setOriginal] = useState(false);
  const [originalError, setOriginalError] = useState<string | null>(null);
  const item = itemAt(pos);

  const detail = useQuery({
    queryKey: ['item', item?.id],
    enabled: !!item,
    queryFn: async (): Promise<ItemDetail> => {
      const { data, error } = await api.GET('/api/items/{id}', {
        params: { path: { id: item!.id } },
      });
      if (error || !data) throw new Error('Could not load this photo');
      return data;
    },
  });

  const step = useCallback(
    (d: number) => {
      setPos((p) => Math.min(total - 1, Math.max(0, p + d)));
      setOriginal(false);
      setOriginalError(null);
    },
    [total],
  );

  // Load neighbours' items and prefetch their previews.
  useEffect(() => {
    for (const d of [0, 1, -1, 2, -2]) ensurePosition(pos + d);
    for (const d of [1, -1]) {
      const n = itemAt(pos + d);
      if (n?.hash) new Image().src = lib.preview(n.hash);
    }
  }, [pos, ensurePosition, itemAt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        t instanceof HTMLSelectElement ||
        (t instanceof HTMLElement && t.isContentEditable)
      ) {
        return;
      }
      const action = viewerActionFor(e);
      if (action === 'next') step(1);
      else if (action === 'prev') step(-1);
      else if (action === 'close') onClose();
      else if (action === 'info') setInfo((v) => !v);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, onClose]);

  // Swipe left/right on touch screens.
  const touch = useRef<{ x: number; y: number } | null>(null);

  const showOriginal = async () => {
    if (!item) return;
    const res = await fetch(lib.original(item.id), {
      method: 'GET',
      headers: { range: 'bytes=0-0' },
    });
    if (res.ok) {
      setOriginal(true);
      setOriginalError(null);
    } else {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      setOriginalError(body?.message ?? 'The original can’t be shown right now.');
    }
  };

  const d = detail.data;
  const src = !item?.hash
    ? null
    : original
      ? lib.original(item.id)
      : d && !d.previewReady
        ? lib.thumb(item.hash)
        : lib.preview(item.hash);

  return (
    <div
      className="viewer"
      role="dialog"
      aria-modal="true"
      aria-label="Photo viewer"
      data-testid="viewer"
      data-position={pos}
      onTouchStart={(e) => (touch.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY })}
      onTouchEnd={(e) => {
        const t = touch.current;
        touch.current = null;
        if (!t) return;
        const dx = e.changedTouches[0]!.clientX - t.x;
        const dy = e.changedTouches[0]!.clientY - t.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
        else if (dy > 80) onClose();
      }}
    >
      <div className="viewer-stage">
        {src ? (
          <img key={src} src={src} alt="" className="viewer-img" />
        ) : (
          <div className="viewer-loading" />
        )}
        {pos > 0 && (
          <button
            type="button"
            className="viewer-nav prev"
            onClick={() => step(-1)}
            aria-label="Previous"
          >
            ‹
          </button>
        )}
        {pos < total - 1 && (
          <button
            type="button"
            className="viewer-nav next"
            onClick={() => step(1)}
            aria-label="Next"
          >
            ›
          </button>
        )}
      </div>

      <div className="viewer-bar">
        <span className="small">
          {d
            ? describeDate(d)
            : (item?.label ??
              (item?.localDate ? formatDay(item.localDate) : item ? 'Undated' : ''))}
          <span className="muted">
            {' '}
            · {pos + 1} of {total.toLocaleString()}
          </span>
        </span>
        <span className="row tight">
          {item && !original && (
            <button type="button" className="secondary" onClick={showOriginal}>
              View original
            </button>
          )}
          {item && (
            <Link
              className="button secondary"
              href={lib.href(`/search?q=${encodeURIComponent(`similar:${item.id}`)}`)}
              data-testid="more-like-this"
            >
              More like this
            </Link>
          )}
          {item && !item.missing && (
            // Every member can download originals (ADR-0013, D13.1).
            <a
              className="button secondary"
              href={`${lib.original(item.id)}?download`}
              download
              data-testid="download-original"
            >
              Download
            </a>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => setInfo((v) => !v)}
            aria-pressed={info}
          >
            Info
          </button>
          <button type="button" className="secondary" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </span>
      </div>

      {(item?.missing || originalError) && (
        <div className="viewer-notice" role="status">
          {item?.missing
            ? 'The original file is missing from the photos folder. Its curation and preview are kept; if the file comes back, the next scan relinks it.'
            : originalError}
        </div>
      )}

      {info && (
        <aside
          className="viewer-info"
          aria-label="Photo info"
          onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}
        >
          {!d && <p className="muted">Loading…</p>}
          {d && <DetailPanel d={d} />}
        </aside>
      )}
    </div>
  );
}
