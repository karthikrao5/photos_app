'use client';

import Link from 'next/link';
import { FlatGrid } from '@/components/photos/flat-grid';
import { useLibrary } from '@/lib/use-library';

/** New photos waiting for a first look, in capture order (D4.1). */
export default function InboxPage() {
  const lib = useLibrary();
  return (
    <FlatGrid
      query={{ view: 'inbox' }}
      title="Inbox"
      empty="Inbox zero. New photos land here after a scan."
      actions={({ total }) =>
        total > 0 && (
          <Link href={lib.href('/triage?set=inbox')} className="button" data-testid="start-triage">
            Start triage
          </Link>
        )
      }
    />
  );
}
