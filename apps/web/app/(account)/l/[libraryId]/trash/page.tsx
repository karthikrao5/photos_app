'use client';

import { EmptyTrashButton } from '@/components/empty-trash';
import { FlatGrid } from '@/components/photos/flat-grid';

/** Hidden from every other view; restorable any time; never emptied automatically (D4.6). */
export default function TrashPage() {
  return (
    <FlatGrid
      query={{ view: 'trash' }}
      title="Trash"
      empty="The Trash is empty."
      actions={({ total }) => <EmptyTrashButton disabled={total === 0} />}
    />
  );
}
