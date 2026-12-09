import { and, type SQL, sql } from 'drizzle-orm';
import { items } from '../db/schema.ts';
import { parseSearch, wantsRejected } from '@photos/shared';
import { searchWhere } from './search.ts';
import { visibleItems } from './visibility.ts';

/**
 * Flat lists of items (Inbox, Trash, an album, a folder; search adds to this), and the query
 * form of a selection: "everything in this list except these" (D4.3), resolved on the server.
 */
export type ListQuery =
  | { view: 'timeline' | 'inbox' | 'trash'; showRejected?: boolean }
  | { view: 'album'; albumId: string; showRejected?: boolean }
  | { view: 'folder'; folderId: string; showRejected?: boolean }
  | { view: 'search'; q: string; showRejected?: boolean };
export type ListView = ListQuery['view'];

const inAlbum = (albumId: string) =>
  sql`exists (select 1 from album_items ai where ai.item_id = ${items.id} and ai.album_id = ${albumId})`;
const inFolder = (folderId: string) =>
  sql`exists (select 1 from files f where f.item_id = ${items.id} and f.folder_id = ${folderId})`;

export function listWhere(q: ListQuery): SQL {
  switch (q.view) {
    case 'trash':
      return visibleItems({ view: 'trash' });
    case 'inbox':
      return and(visibleItems({ showRejected: q.showRejected }), sql`${items.inbox}`)!;
    case 'timeline':
      return visibleItems({ showRejected: q.showRejected });
    case 'album':
      return and(
        visibleItems({ showRejected: q.showRejected, includeTrashed: true }),
        inAlbum(q.albumId),
      )!;
    case 'folder':
      // An item with files in several folders appears in each of them (D5.2, D2.4).
      return and(visibleItems({ showRejected: q.showRejected }), inFolder(q.folderId))!;
    case 'search': {
      // Asking for `rejected` shows rejected items even with the switch off.
      const query = parseSearch(q.q);
      const showRejected = q.showRejected || wantsRejected(query);
      return and(visibleItems({ showRejected }), searchWhere(query))!;
    }
  }
}

/** Inbox in capture order (oldest first, D4.2); Trash most recently trashed first; albums custom. */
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
    case 'search':
      return [
        sql`${items.effLocalDate} desc nulls last`,
        sql`${items.effSortAt} desc nulls last`,
        sql`${items.id} desc`,
      ];
    case 'album':
      return [
        sql`(select ai.position from album_items ai where ai.item_id = ${items.id} and ai.album_id = ${q.albumId}) collate "C"`,
        sql`${items.id}`,
      ];
    case 'folder':
      return [
        sql`(select min(f.path) from files f where f.item_id = ${items.id} and f.folder_id = ${q.folderId})`,
        sql`${items.id}`,
      ];
  }
}

export type Selection = { ids: string[] } | { query: ListQuery; exclude?: string[] };
