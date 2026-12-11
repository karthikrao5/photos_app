'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { isRanked, parseSearch } from '@photos/shared';
import { FlatGrid } from '@/components/photos/flat-grid';
import { useLibrary } from '@/lib/use-library';

function SearchResults() {
  const lib = useLibrary();
  const q = useSearchParams().get('q') ?? '';
  if (!q.trim())
    return (
      <div className="page-message">
        <h2>Search</h2>
        <p className="muted">
          Type words to match titles, captions, tags, people, albums and folders, or use filters:
        </p>
        <ul className="search-help">
          <li>
            <code>tag:beach</code> <code>person:Anna</code>{' '}
            <code>album:&quot;Japan 2024&quot;</code> <code>folder:2024/Trips</code>
          </li>
          <li>
            <code>fav</code> <code>rejected</code> <code>inbox</code> <code>missing</code>{' '}
            <code>undated</code> <code>has:location</code>
          </li>
          <li>
            <code>date:2024</code> <code>date:2024-06</code> <code>date:2024-01..2024-03</code>{' '}
            <code>camera:iphone</code> <code>place:kyoto</code> <code>category:food</code>
          </li>
          <li>
            Describe what a photo shows: <code>shows:&quot;dog on a beach&quot;</code> puts the best
            matches first
          </li>
          <li>
            Put <code>-</code> in front to exclude: <code>-tag:screenshot</code>
          </li>
        </ul>
      </div>
    );
  return (
    <FlatGrid
      key={q}
      query={{ view: 'search', q }}
      // Description and More like this chips order by match (ADR-0016, D16.4, D16.5).
      title={isRanked(parseSearch(q)) ? 'Best matches' : 'Search'}
      empty="No photos match."
      actions={({ total }) =>
        total > 0 && (
          <Link
            href={lib.href(`/triage?set=${encodeURIComponent(`search:${q}`)}`)}
            className="button secondary"
          >
            Triage these
          </Link>
        )
      }
    />
  );
}

/** Search results (D5.4): a normal grid, ready for bulk edit, triage or adding to an album. */
export default function SearchPage() {
  return (
    <Suspense>
      <SearchResults />
    </Suspense>
  );
}
