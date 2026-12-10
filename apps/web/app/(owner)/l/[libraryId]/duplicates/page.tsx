'use client';

import { useLibrary } from '@/lib/use-library';
import type { DuplicatesResponse } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { formatBytes } from '@/lib/format';

type Sort = 'wasted' | 'count' | 'path';
const PAGE = 100;

/** The duplicates report (D2.5): the app lists them; cleaning up is done with other tools. */
export default function DuplicatesPage() {
  const lib = useLibrary();
  const [sort, setSort] = useState<Sort>('wasted');
  const [page, setPage] = useState(0);
  const toast = useToast();
  const q = useQuery({
    queryKey: ['duplicates', sort, page],
    queryFn: async (): Promise<DuplicatesResponse | null> =>
      (
        await api.GET('/api/duplicates', {
          params: { query: { sort, offset: page * PAGE, limit: PAGE } },
        })
      ).data ?? null,
  });
  const d = q.data;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: `Copied ${what}` });
    } catch {
      toast({ message: 'Copying is blocked by the browser; use Download list.', tone: 'error' });
    }
  };

  return (
    <main className="wide">
      <div className="page-head">
        <div>
          <h1>Duplicates</h1>
          <p className="muted">
            The same content found at more than one path. Each group is one photo in the library.
            The app never deletes anything; use these lists to clean up the drive with other tools.
          </p>
        </div>
        {d && d.groups > 0 && (
          <div className="row tight">
            <label className="row tight small inline-label">
              Sort
              <select
                value={sort}
                onChange={(e) => (setSort(e.target.value as Sort), setPage(0))}
                aria-label="Sort"
              >
                <option value="wasted">Most space wasted</option>
                <option value="count">Most copies</option>
                <option value="path">Path</option>
              </select>
            </label>
            <a
              className="button secondary"
              href={lib.api(`/duplicates/export?sort=${sort}`)}
              download
              data-testid="download-duplicates"
            >
              Download list
            </a>
          </div>
        )}
      </div>
      {q.isPending && <p className="muted">Loading…</p>}
      {d && (
        <>
          <p data-testid="duplicates-summary">
            {d.groups === 0
              ? 'No duplicates found.'
              : `${d.groups.toLocaleString()} group${d.groups === 1 ? '' : 's'}, ${d.files.toLocaleString()} files, ${formatBytes(d.wasted)} in extra copies.`}
          </p>
          <ul className="dup-groups">
            {d.items.map((g) => (
              <li key={g.hash} className="dup-group" data-testid="dup-group">
                <div className="row tight dup-head">
                  <strong>
                    {g.count} copies · {formatBytes(g.size)} each
                  </strong>
                  <span className="muted small">{formatBytes(g.wasted)} extra</span>
                  <button
                    type="button"
                    className="link small"
                    onClick={() =>
                      void copy(g.files.map((f) => f.path).join('\n'), `${g.count} paths`)
                    }
                  >
                    Copy paths
                  </button>
                </div>
                <ul className="dup-files">
                  {g.files.map((f) => (
                    <li key={f.path}>
                      <code>{f.path}</code>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {d.groups > PAGE && (
            <div className="row tight pager">
              <button
                type="button"
                className="secondary"
                disabled={page === 0}
                onClick={() => setPage((p) => p - 1)}
              >
                Previous
              </button>
              <span className="muted small">
                Page {page + 1} of {Math.ceil(d.groups / PAGE)}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={(page + 1) * PAGE >= d.groups}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </main>
  );
}
