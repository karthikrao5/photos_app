'use client';

import type { ViewerAlbumResponse, ViewerPhoto } from '@photos/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { viewerApi, viewerPreview, viewerThumb } from '@/lib/viewer-api';

function describeDate(p: ViewerPhoto): string | null {
  if (p.dateLabel) return p.dateLabel; // approximate dates as entered
  if (!p.localDate) return null;
  const d = new Date(`${p.localDate}T12:00:00`);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** A shared album: a grid of previews and a swipeable lightbox. */
export function ShareAlbum({ id }: { id: string }) {
  const router = useRouter();
  const [data, setData] = useState<ViewerAlbumResponse | null>(null);
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    void viewerApi.album(id).then((r) => {
      if (r.status === 401) router.replace(r.error === 'invite_ended' ? '/s?ended=1' : '/s');
      else if (!r.data) setMissing(true);
      else setData(r.data);
    });
  }, [id, router]);

  if (missing)
    return (
      <p className="share-card">
        This album isn&apos;t shared with you. <Link href="/s">Back</Link>
      </p>
    );
  if (!data) return <p className="share-card muted">Loading…</p>;
  return (
    <main className="share-main">
      <header className="share-head">
        <div>
          <Link href="/s" className="muted small">
            ← Shared albums
          </Link>
          <h1 data-testid="share-album-title">{data.album.title}</h1>
          {data.album.description && <p className="muted">{data.album.description}</p>}
        </div>
      </header>
      <ul className="share-grid">
        {data.photos.map((p, i) => (
          <li key={p.id}>
            <button
              type="button"
              className="share-thumb"
              onClick={() => setOpen(i)}
              aria-label={p.title ?? `Photo ${i + 1}`}
            >
              <img src={viewerThumb(p.hash)} alt="" loading="lazy" />
            </button>
          </li>
        ))}
      </ul>
      {open !== null && (
        <Lightbox
          photos={data.photos}
          index={open}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
    </main>
  );
}

function Lightbox({
  photos,
  index,
  onIndex,
  onClose,
}: {
  photos: ViewerPhoto[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const p = photos[index]!;
  const go = useCallback(
    (d: number) => {
      const n = index + d;
      if (n >= 0 && n < photos.length) onIndex(n);
    },
    [index, photos.length, onIndex],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);
  // Preload neighbors.
  useEffect(() => {
    for (const d of [1, -1]) {
      const q = photos[index + d];
      if (q) new Image().src = viewerPreview(q.hash);
    }
  }, [index, photos]);
  const touch = useRef<number | null>(null);
  const date = describeDate(p);
  return (
    <div
      className="share-lightbox"
      role="dialog"
      aria-modal
      data-testid="share-lightbox"
      onPointerDown={(e) => (touch.current = e.clientX)}
      onPointerUp={(e) => {
        if (touch.current === null) return;
        const dx = e.clientX - touch.current;
        touch.current = null;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button type="button" className="share-close" onClick={onClose} aria-label="Close">
        ×
      </button>
      <img key={p.hash} src={viewerPreview(p.hash)} alt={p.title ?? ''} draggable={false} />
      {index > 0 && (
        <button
          type="button"
          className="share-nav prev"
          onClick={() => go(-1)}
          aria-label="Previous"
        >
          ‹
        </button>
      )}
      {index < photos.length - 1 && (
        <button type="button" className="share-nav next" onClick={() => go(1)} aria-label="Next">
          ›
        </button>
      )}
      {(p.title || p.caption || date || p.people.length > 0) && (
        <div className="share-caption">
          {p.title && <strong>{p.title}</strong>}
          {p.caption && <span>{p.caption}</span>}
          <span className="muted small">
            {[date, p.people.join(', ')].filter(Boolean).join(' · ')}
          </span>
        </div>
      )}
    </div>
  );
}
