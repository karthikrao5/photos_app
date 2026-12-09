'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { type ViewerAlbumSummary, viewerApi, viewerThumb } from '@/lib/viewer-api';
import { CodeEntry } from './code-entry';

/** /s: the albums this invite can see, or code entry when there's no (valid) invite yet. */
export function ShareHome() {
  const [state, setState] = useState<'loading' | 'code' | { albums: ViewerAlbumSummary[] }>(
    'loading',
  );
  const [ended, setEnded] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await viewerApi.albums();
    if (r.data) setState({ albums: r.data.albums });
    else {
      // Only say "ended" when there was an invite that stopped working (here, or on the page
      // that sent us here: that request already cleared the cookie).
      const ended =
        r.error === 'invite_ended' || new URLSearchParams(window.location.search).has('ended');
      setEnded(ended ? 'This invite has ended or expired. Ask for a new code.' : null);
      setState('code');
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (state === 'loading') return <p className="share-card muted">Loading…</p>;
  if (state === 'code') return <CodeEntry initialError={ended} onDone={() => void load()} />;
  return (
    <main className="share-main">
      <header className="share-head">
        <h1>Shared albums</h1>
        <button
          type="button"
          className="link"
          onClick={async () => {
            await viewerApi.logout();
            setState('code');
          }}
        >
          Leave
        </button>
      </header>
      {state.albums.length === 0 && (
        <p className="muted">Nothing is shared with this invite right now.</p>
      )}
      <ul className="share-albums">
        {state.albums.map((a) => (
          <li key={a.id}>
            <Link href={`/s/a/${a.id}`} className="share-album-card" data-testid="share-album">
              <span className="share-cover">
                {a.coverHash && <img src={viewerThumb(a.coverHash)} alt="" />}
              </span>
              <span className="share-album-title">{a.title}</span>
              <span className="muted small">
                {a.count} photo{a.count === 1 ? '' : 's'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
