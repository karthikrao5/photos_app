'use client';

import { errorMessage } from '@photos/api-client';
import type { MissingItem, MissingResponse } from '@photos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useLibraryVersion, useToast } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { useLibrary } from '@/lib/use-library';
import { formatDateTime } from '@/lib/format';

const PAGE = 100;

function curatedSummary(c: MissingItem['curated']): string {
  const parts: string[] = [];
  if (c.title) parts.push(`title “${c.title}”`);
  if (c.caption) parts.push('caption');
  if (c.favorite) parts.push('favorite');
  if (c.rejected) parts.push('rejected');
  if (c.dateEdited) parts.push('edited date');
  if (c.locationEdited) parts.push('edited location');
  if (c.tags.length) parts.push(`tags: ${c.tags.join(', ')}`);
  if (c.people.length) parts.push(`people: ${c.people.join(', ')}`);
  if (c.albums.length) parts.push(`albums: ${c.albums.join(', ')}`);
  return parts.join(' · ');
}

type Pending = { selection: { ids: string[] } | { all: true }; count: number; curated: number };

/**
 * Missing items (D2.4): files no longer found on the drive. Their curated data is kept and they
 * relink if the file comes back. Forgetting is the only way curated data is deleted (D7.3).
 */
export function MissingView() {
  const lib = useLibrary();
  const qc = useQueryClient();
  const toast = useToast();
  const { bump } = useLibraryVersion();
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Pending | null>(null);
  const q = useQuery({
    queryKey: ['missing', page],
    queryFn: async (): Promise<MissingResponse | null> =>
      (await api.GET('/api/missing', { params: { query: { offset: page * PAGE, limit: PAGE } } }))
        .data ?? null,
  });
  const data = q.data;
  if (q.isPending) return <main className="page-message muted">Loading…</main>;
  if (!data) return <main className="page-message">Could not load missing items.</main>;

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const onPage = data.items;
  const selectedItems = onPage.filter((i) => selected.has(i.id));

  return (
    <main className="wide missing-page">
      <div className="page-head">
        <div>
          <h1>Missing</h1>
          <p className="muted">
            {data.total === 0
              ? 'Nothing is missing. Every photo in the library was found on the last scan.'
              : `${data.total.toLocaleString()} item${data.total === 1 ? '' : 's'} no longer found on the drive, ${data.curatedTotal.toLocaleString()} with curated data. They come back with everything intact if the files reappear (moved or restored) before the next scan.`}
          </p>
        </div>
        {data.total > 0 && (
          <div className="row tight">
            <button
              type="button"
              className="secondary danger"
              disabled={selectedItems.length === 0}
              onClick={() =>
                setPending({
                  selection: { ids: selectedItems.map((i) => i.id) },
                  count: selectedItems.length,
                  curated: selectedItems.filter((i) => i.curated.any).length,
                })
              }
            >
              Forget selected{selectedItems.length ? ` (${selectedItems.length})` : ''}
            </button>
            <button
              type="button"
              className="danger"
              onClick={() =>
                setPending({
                  selection: { all: true },
                  count: data.total,
                  curated: data.curatedTotal,
                })
              }
            >
              Forget all {data.total.toLocaleString()}
            </button>
          </div>
        )}
      </div>

      {data.total > 0 && (
        <table className="missing-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="Select all on this page"
                  checked={onPage.length > 0 && selectedItems.length === onPage.length}
                  onChange={(e) =>
                    setSelected(new Set(e.target.checked ? onPage.map((i) => i.id) : []))
                  }
                />
              </th>
              <th />
              <th>Last known path</th>
              <th>Missing since</th>
              <th>Curated data</th>
            </tr>
          </thead>
          <tbody>
            {onPage.map((it) => (
              <tr key={it.id} data-testid="missing-row" data-item={it.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${it.paths[0]?.path ?? it.id}`}
                    checked={selected.has(it.id)}
                    onChange={() => toggle(it.id)}
                  />
                </td>
                <td>
                  {it.hash ? (
                    <img className="missing-thumb" src={lib.thumb(it.hash)} alt="" />
                  ) : null}
                </td>
                <td className="paths">
                  {it.paths.map((p) => (
                    <div key={p.path}>{p.path}</div>
                  ))}
                </td>
                <td className="nowrap">
                  {it.missingSince ? formatDateTime(it.missingSince) : '—'}
                </td>
                <td className={it.curated.any ? '' : 'muted'}>
                  {it.curated.any ? curatedSummary(it.curated) : 'None'}
                  {it.curated.trashed && <span className="muted"> (in Trash)</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.total > PAGE && (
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
            {page * PAGE + 1}–{Math.min((page + 1) * PAGE, data.total)} of{' '}
            {data.total.toLocaleString()}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={(page + 1) * PAGE >= data.total}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      )}

      {pending && (
        <ForgetDialog
          pending={pending}
          backupWarning={data.backupWarning}
          lastBackupAt={data.lastBackupAt}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            const { data: res, error } = await api.POST('/api/missing/forget', {
              body: { selection: pending.selection, expectedCount: pending.count },
            });
            setPending(null);
            if (error || !res) {
              toast({ message: errorMessage(error), tone: 'error' });
              return;
            }
            toast({
              message: `Forgot ${res.forgotten.toLocaleString()} missing item${res.forgotten === 1 ? '' : 's'}`,
            });
            setSelected(new Set());
            setPage(0);
            void qc.invalidateQueries({ queryKey: ['missing'] });
            bump();
          }}
        />
      )}
    </main>
  );
}

function ForgetDialog({
  pending,
  backupWarning,
  lastBackupAt,
  onCancel,
  onConfirm,
}: {
  pending: Pending;
  backupWarning: boolean;
  lastBackupAt: string | null;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const lib = useLibrary();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [backupAck, setBackupAck] = useState(!backupWarning);
  const bulk = pending.count > 1;
  const ok = backupAck && (!bulk || typed.replace(/[,\s]/g, '') === String(pending.count));
  const n = pending.count.toLocaleString();

  return (
    <div className="dialog-backdrop" onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <div
        className="dialog"
        role="dialog"
        aria-modal
        aria-label="Forget missing items"
        data-testid="forget-dialog"
      >
        <h2>
          Forget {n} missing item{pending.count === 1 ? '' : 's'}?
        </h2>
        <p>
          {pending.curated > 0 ? (
            <>
              <strong>{pending.curated.toLocaleString()}</strong> of them{' '}
              {pending.curated === 1 ? 'has' : 'have'} curated data (titles, tags, people, albums,
              dates…) that will be <strong>permanently deleted</strong>, along with their history.
            </>
          ) : (
            'None of them has curated data.'
          )}{' '}
          This can&apos;t be undone. If the files come back later, they&apos;ll be new photos in the
          Inbox.
        </p>
        {backupWarning && !backupAck && (
          <div className="warning" data-testid="backup-warning">
            <p>
              {lastBackupAt
                ? `The last successful database backup was ${formatDateTime(lastBackupAt)}, more than a day ago.`
                : 'There is no successful database backup yet.'}{' '}
              Without a recent backup, forgotten data can&apos;t be recovered.
            </p>
            <div className="row tight">
              <Link href={lib.href('/settings/backups')} className="button secondary">
                Back up first
              </Link>
              <button type="button" className="secondary" onClick={() => setBackupAck(true)}>
                Continue without a backup
              </button>
            </div>
          </div>
        )}
        {backupAck && bulk && (
          <label>
            Type <strong>{pending.count}</strong> to confirm
            <input
              autoFocus
              inputMode="numeric"
              aria-label="Number of items to forget"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
        )}
        <div className="row tight dialog-actions">
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="danger"
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm();
            }}
          >
            {busy ? 'Forgetting…' : `Forget ${n}`}
          </button>
        </div>
      </div>
    </div>
  );
}
