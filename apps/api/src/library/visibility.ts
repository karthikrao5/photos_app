import { type SQL, sql } from 'drizzle-orm';
import { items } from '../db/schema.ts';

/**
 * The one place that decides which items a list, count, search or selection may include
 * (D4.5, D4.6, D2.4, D5.1). Every query that lists or counts items must use it.
 *  - Trashed items appear only in the Trash view — and in albums, flagged (D5.1).
 *  - Rejected items are hidden unless showRejected; the UI marks them when shown.
 *  - Missing items stay visible; the UI marks them.
 */
export interface VisibilityOptions {
  view?: 'library' | 'trash';
  showRejected?: boolean;
  /** Albums show trashed members, clearly marked, rather than dropping them (D5.1). */
  includeTrashed?: boolean;
}

export function visibleItems(opts: VisibilityOptions = {}): SQL {
  if (opts.view === 'trash') return sql`${items.trashedAt} is not null`;
  const trash = opts.includeTrashed ? sql`true` : sql`${items.trashedAt} is null`;
  return opts.showRejected ? sql`(${trash})` : sql`(${trash} and not ${items.rejected})`;
}
