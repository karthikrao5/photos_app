'use client';

import type { GridItem } from '@photos/shared';
import type { MouseEvent } from 'react';
import { isApproximate } from '@/lib/dates';
import { useLibrary } from '@/lib/use-library';

/** One square thumbnail. Shared by every grid (timeline, Inbox, albums, folders, search, Trash). */
export function ThumbCell({
  item,
  size,
  selected = false,
  focused = false,
  selecting = false,
  onClick,
  onCheck,
}: {
  item: GridItem | undefined;
  size: number;
  selected?: boolean;
  focused?: boolean;
  selecting?: boolean;
  onClick?: (e: MouseEvent) => void;
  onCheck?: (e: MouseEvent) => void;
}) {
  const lib = useLibrary();
  if (!item) return <div className="cell loading" style={{ width: size, height: size }} />;
  const classes = [
    'cell',
    selected && 'selected',
    focused && 'focused',
    selecting && 'selecting',
    item.rejected && 'rejected',
    item.trashed && 'trashed',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      className={classes}
      style={{ width: size, height: size }}
      onClick={onClick}
      role="gridcell"
      aria-selected={selected}
      aria-label={item.label ?? item.localDate ?? 'Undated photo'}
      data-item={item.id}
    >
      {item.hash && (
        <img src={lib.thumb(item.hash)} alt="" loading="lazy" decoding="async" draggable={false} />
      )}
      {onCheck && (
        <button
          type="button"
          className="cell-check"
          aria-label={selected ? 'Deselect' : 'Select'}
          aria-pressed={selected}
          tabIndex={-1}
          onClick={onCheck}
        >
          {selected ? '✓' : ''}
        </button>
      )}
      {item.favorite && (
        <span className="cell-fav" aria-label="Favorite">
          ★
        </span>
      )}
      {item.rejected && <span className="cell-badge rejected">rejected</span>}
      {item.trashed && <span className="cell-badge trashed">in Trash</span>}
      {item.trashEmptied ? (
        <span className="cell-badge waiting" title="On the exported deletion list">
          {item.missing ? 'deleted from drive' : 'waiting for deletion from drive'}
        </span>
      ) : (
        item.missing && (
          <span
            className="cell-badge missing"
            title="The original file is missing from the photos folder"
          >
            missing
          </span>
        )
      )}
      {isApproximate(item) && (
        <span className="cell-badge approx" title={`Approximate date: ${item.label ?? ''}`}>
          ≈ {item.label}
        </span>
      )}
    </div>
  );
}
