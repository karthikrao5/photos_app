import { type SQL, sql } from 'drizzle-orm';
import { items } from '../db/schema.ts';

/**
 * The one place that decides which items a list, count, search or selection may include
 * (D4.5, D4.6, D2.4). Every query that lists or counts items must use it.
 *  - Trashed items appear only in the Trash view.
 *  - Rejected items are hidden unless showRejected; the UI marks them when shown.
 *  - Missing items stay visible; the UI marks them.
 */
export interface VisibilityOptions {
  view?: 'library' | 'trash';
  showRejected?: boolean;
}

export function visibleItems(opts: VisibilityOptions = {}): SQL {
  if (opts.view === 'trash') return sql`${items.trashedAt} is not null`;
  return opts.showRejected
    ? sql`${items.trashedAt} is null`
    : sql`(${items.trashedAt} is null and not ${items.rejected})`;
}
