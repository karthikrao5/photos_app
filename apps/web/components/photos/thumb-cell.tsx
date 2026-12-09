'use client';

import type { GridItem } from '@photos/shared';
import { thumbUrl } from '@/lib/browser-api';
import { isApproximate } from '@/lib/dates';

/** One square thumbnail. Shared by every grid (timeline, Inbox, albums, folders, search, Trash). */
export function ThumbCell({
  item,
  size,
  onOpen,
}: {
  item: GridItem | undefined;
  size: number;
  onOpen?: () => void;
}) {
  if (!item) return <div className="cell loading" style={{ width: size, height: size }} />;
  return (
    <button
      type="button"
      className="cell"
      style={{ width: size, height: size }}
      onClick={onOpen}
      aria-label={item.label ?? item.localDate ?? 'Undated photo'}
      data-item={item.id}
    >
      {item.hash && (
        <img src={thumbUrl(item.hash)} alt="" loading="lazy" decoding="async" draggable={false} />
      )}
      {item.missing && (
        <span
          className="cell-badge missing"
          title="The original file is missing from the photos folder"
        >
          missing
        </span>
      )}
      {isApproximate(item) && (
        <span className="cell-badge approx" title={`Approximate date: ${item.label ?? ''}`}>
          ≈ {item.label}
        </span>
      )}
    </button>
  );
}
