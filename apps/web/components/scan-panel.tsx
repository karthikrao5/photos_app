'use client';

import { useCan } from '@/lib/role';

import { createApiClient, errorMessage } from '@photos/api-client';
import type { LibraryStats, ScanRun } from '@photos/shared';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLibraryVersion } from '@/components/toasts';
import { formatAgo } from '@/lib/format';
import { useLibrary } from '@/lib/use-library';

const api = createApiClient('');

type Scan = ScanRun;
type Stats = LibraryStats;

const ACTIVE = new Set(['queued', 'running', 'paused']);
const PHASE: Record<string, string> = {
  check: 'Checking the photos folder',
  discover: 'Finding files',
  hash: 'Reading new and changed files',
  reconcile: 'Updating the library',
  done: 'Done',
};

/**
 * "Scan now" with live progress (ADR-0002, D2.3). The app stays usable while a scan runs;
 * scans can be paused and resumed without redoing finished work.
 */
function ScanPanelInner() {
  const lib = useLibrary();
  const [scan, setScan] = useState<Scan | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [s, st] = await Promise.all([
      api.GET('/api/scans/current'),
      api.GET('/api/library/stats'),
    ]);
    if (s.data) setScan(s.data.scan);
    if (st.data) setStats(st.data);
  }, []);

  // Photos appear in the timeline as a scan finds them: reload it when the item count moves.
  const { bump } = useLibraryVersion();
  const seenItems = useRef<number | null>(null);
  useEffect(() => {
    if (!stats) return;
    if (seenItems.current !== null && seenItems.current !== stats.items) bump();
    seenItems.current = stats.items;
  }, [stats, bump]);

  const active = scan !== null && ACTIVE.has(scan.status);
  const thumbsPending = (stats?.thumbnails.pending ?? 0) > 0;

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!active && !thumbsPending) return;
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [active, thumbsPending, refresh]);

  const act = async (fn: () => Promise<{ error?: unknown }>) => {
    setBusy(true);
    setError(null);
    const { error } = await fn();
    if (error) setError(errorMessage(error));
    await refresh();
    setBusy(false);
  };

  const p = scan?.progress;
  const done = p ? p.hashed + p.unchanged + p.errors : 0;
  const pct = p && p.discovered > 0 ? Math.round((done / p.discovered) * 100) : 0;

  return (
    <section className="card">
      <div className="card-head">
        <h2>Library</h2>
        <div className="row tight">
          {!active && (
            <button type="button" disabled={busy} onClick={() => act(() => api.POST('/api/scans'))}>
              Scan now
            </button>
          )}
          {scan && scan.status === 'running' && !scan.pauseRequested && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                act(() => api.POST('/api/scans/{id}/pause', { params: { path: { id: scan.id } } }))
              }
            >
              Pause
            </button>
          )}
          {scan && scan.status === 'paused' && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(() => api.POST('/api/scans/{id}/resume', { params: { path: { id: scan.id } } }))
              }
            >
              Resume
            </button>
          )}
          {active && scan && !scan.cancelRequested && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                act(() => api.POST('/api/scans/{id}/cancel', { params: { path: { id: scan.id } } }))
              }
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      {stats && (
        <p className="muted">
          {stats.items.toLocaleString()} photos · {stats.inbox.toLocaleString()} in the Inbox
          {stats.missing > 0 && (
            <>
              {' · '}
              <Link href={lib.href('/missing')}>{stats.missing.toLocaleString()} missing</Link>
            </>
          )}
          {stats.duplicateFiles > 0 && (
            <>
              {' · '}
              <Link href={lib.href('/duplicates')}>
                {stats.duplicateFiles.toLocaleString()} duplicate files
              </Link>
            </>
          )}
        </p>
      )}

      {scan && active && p && (
        <div className="stack tight">
          <div className="muted small">
            {scan.status === 'paused'
              ? 'Paused'
              : scan.status === 'queued'
                ? 'Waiting to start'
                : PHASE[scan.phase]}
            {scan.pauseRequested && ' · pausing after the current batch'}
            {scan.cancelRequested && ' · cancelling'}
          </div>
          {scan.phase === 'hash' && (
            <>
              <progress max={100} value={pct} />
              <div className="small muted">
                {done.toLocaleString()} of {p.discovered.toLocaleString()} files (
                {p.unchanged.toLocaleString()} unchanged)
                {p.errors > 0 && <> · {p.errors} unreadable</>}
              </div>
            </>
          )}
          {scan.phase === 'discover' && (
            <div className="small muted">{p.discovered.toLocaleString()} images found so far</div>
          )}
        </div>
      )}

      {scan && !active && (
        <p className="small">
          Last scan {scan.status === 'completed' ? 'finished' : scan.status}{' '}
          {formatAgo(scan.finishedAt)}
          {scan.status === 'completed' && (
            <span className="muted">
              {' '}
              · {scan.result.new} new · {scan.result.changed} changed · {scan.result.moved} moved ·{' '}
              {scan.result.reappeared} reappeared · {scan.result.duplicate} duplicates ·{' '}
              {scan.result.missing} missing · ignored: {scan.ignored.video} videos,{' '}
              {scan.ignored.raw} RAW, {scan.ignored.other} other
            </span>
          )}
          {scan.error && <span className="error"> · {scan.error}</span>}
        </p>
      )}
      {!scan && <p className="muted small">The photos folder hasn&apos;t been scanned yet.</p>}

      {stats && (stats.thumbnails.pending > 0 || stats.thumbnails.failed > 0) && (
        <p className="small muted">
          Thumbnails: {stats.thumbnails.ready.toLocaleString()} ready
          {stats.thumbnails.pending > 0 && <>, {stats.thumbnails.pending.toLocaleString()} to go</>}
          {stats.thumbnails.failed > 0 && (
            <span className="error">, {stats.thumbnails.failed} failed</span>
          )}
        </p>
      )}

      <p className="small muted">
        A file that was both moved and edited between scans can&apos;t be matched: it shows up as a
        new photo, and the old one as missing.
      </p>

      <div className="row">
        <button
          type="button"
          className="link"
          disabled={busy}
          onClick={() => {
            if (confirm('Delete all thumbnails and previews and generate them again?')) {
              void act(() => api.POST('/api/library/thumbnails/rebuild'));
            }
          }}
        >
          Rebuild thumbnails
        </button>
        {error && <span className="form-error">{error}</span>}
      </div>
    </section>
  );
}

/** Only for admins and up (ADR-0013, D13.1): other roles don't see it. */
export function ScanPanel() {
  return useCan('admin') ? <ScanPanelInner /> : null;
}
