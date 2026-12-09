'use client';

import type { GridItem, ItemDetail } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, originalUrl, previewUrl, thumbUrl } from '@/lib/browser-api';
import { formatDay } from '@/lib/dates';
import { formatBytes, formatDateTime } from '@/lib/format';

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
      if (n?.hash) new Image().src = previewUrl(n.hash);
    }
  }, [pos, ensurePosition, itemAt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'Escape') onClose();
      else if (e.key === 'i') setInfo((v) => !v);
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
    const res = await fetch(originalUrl(item.id), {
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
      ? originalUrl(item.id)
      : d && !d.previewReady
        ? thumbUrl(item.hash)
        : previewUrl(item.hash);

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
          {item?.label ?? (item?.localDate ? formatDay(item.localDate) : item ? 'Undated' : '')}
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
        <aside className="viewer-info" aria-label="Photo info">
          {!d && <p className="muted">Loading…</p>}
          {d && <InfoPanel d={d} />}
        </aside>
      )}
    </div>
  );
}

function InfoPanel({ d }: { d: ItemDetail }) {
  const ex = d.extracted;
  const offset =
    ex?.takenOffsetMinutes != null
      ? `UTC${ex.takenOffsetMinutes >= 0 ? '+' : '−'}${String(Math.floor(Math.abs(ex.takenOffsetMinutes) / 60)).padStart(2, '0')}:${String(Math.abs(ex.takenOffsetMinutes) % 60).padStart(2, '0')}`
      : null;
  return (
    <dl className="info-list">
      <dt>Taken</dt>
      <dd>
        {d.effective.label ??
          (ex?.takenLocal
            ? `${ex.takenLocal.slice(0, 16)}${offset ? ` (${offset})` : ''}`
            : 'Unknown')}
      </dd>
      {(d.effective.place || d.effective.lat !== null) && (
        <>
          <dt>Place</dt>
          <dd>
            {d.effective.place}
            {d.effective.lat !== null && d.effective.lon !== null && (
              <span className="muted small">
                {' '}
                {d.effective.lat.toFixed(5)}, {d.effective.lon.toFixed(5)}
              </span>
            )}
          </dd>
        </>
      )}
      {ex && (ex.make || ex.model) && (
        <>
          <dt>Camera</dt>
          <dd>
            {[ex.make, ex.model].filter(Boolean).join(' ')}
            {ex.lens && <div className="muted small">{ex.lens}</div>}
          </dd>
        </>
      )}
      {ex?.width && ex.height && (
        <>
          <dt>Size</dt>
          <dd>
            {ex.width} × {ex.height}
          </dd>
        </>
      )}
      <dt>Files</dt>
      <dd>
        {d.files.map((f) => (
          <div key={f.id} className="small">
            <code>{f.path}</code>{' '}
            <span className="muted">
              {f.format.toUpperCase()} · {formatBytes(f.size)}
              {f.role === 'duplicate' && ' · duplicate copy'}
              {f.missingSince && ` · missing since ${formatDateTime(f.missingSince)}`}
            </span>
          </div>
        ))}
      </dd>
      <dt>Added</dt>
      <dd>{formatDateTime(d.createdAt)}</dd>
      {d.events.length > 1 && (
        <>
          <dt>File history</dt>
          <dd>
            {d.events.map((e, i) => (
              <div key={i} className="small muted">
                {formatDateTime(e.at)} · {e.kind}
              </div>
            ))}
          </dd>
        </>
      )}
    </dl>
  );
}
