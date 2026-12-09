import { and, type SQL, sql } from 'drizzle-orm';
import { items } from '../db/schema.ts';
import { visibleItems } from './visibility.ts';

/**
 * Flat lists of items (Inbox, Trash; albums, folders and search add to this), and the query
 * form of a selection: "everything in this list except these" (D4.3), resolved on the server.
 */
export type ListView = 'timeline' | 'inbox' | 'trash';

export interface ListQuery {
  view: ListView;
  showRejected?: boolean;
}

export function listWhere(q: ListQuery): SQL {
  switch (q.view) {
    case 'trash':
      return visibleItems({ view: 'trash' });
    case 'inbox':
      return and(visibleItems({ showRejected: q.showRejected }), sql`${items.inbox}`)!;
    case 'timeline':
      return visibleItems({ showRejected: q.showRejected });
  }
}

/** Inbox in capture order (oldest first, D4.2); Trash most recently trashed first. */
export function listOrder(q: ListQuery): SQL[] {
  switch (q.view) {
    case 'trash':
      return [sql`${items.trashedAt} desc`, sql`${items.id} desc`];
    case 'inbox':
      return [
        sql`${items.effLocalDate} asc nulls last`,
        sql`${items.effSortAt} asc nulls last`,
        sql`${items.id} asc`,
      ];
    case 'timeline':
      return [
        sql`${items.effLocalDate} desc nulls last`,
        sql`${items.effSortAt} desc nulls last`,
        sql`${items.id} desc`,
      ];
  }
}

export type Selection = { ids: string[] } | { query: ListQuery; exclude?: string[] };
