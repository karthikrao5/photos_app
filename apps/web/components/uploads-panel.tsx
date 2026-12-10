'use client';

import { errorMessage } from '@photos/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/browser-api';
import { formatBytes, formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/role';
import { useToast } from './toasts';

/**
 * Uploads that failed processing, with Retry for admins (ADR-0012, D12.4), and videos kept but
 * not shown yet (D12.6).
 */
export function UploadsPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const admin = useCan('admin');
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['upload-problems'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/uploads');
      if (!data) throw new Error(errorMessage(error));
      return data;
    },
  });
  if (!q.data) return null;
  const { failed, videos } = q.data;

  const retry = async (id?: string) => {
    setBusy(true);
    const { data, error } = await api.POST('/api/uploads/retry', { body: id ? { id } : {} });
    setBusy(false);
    if (!data) return toast({ message: errorMessage(error), tone: 'error' });
    toast({ message: `Processing ${data.queued} upload${data.queued === 1 ? '' : 's'} again` });
    void qc.invalidateQueries({ queryKey: ['upload-problems'] });
  };

  return (
    <div className="stack" data-testid="uploads-panel">
      {videos.count > 0 && (
        <p className="muted small" data-testid="kept-videos">
          {videos.count.toLocaleString()} video{videos.count === 1 ? '' : 's'} (
          {formatBytes(videos.bytes)}) stored, not yet shown: videos are kept and counted, and will
          appear once the app can show them.
        </p>
      )}
      {failed.length > 0 && (
        <>
          <div className="row spread">
            <h3>Uploads that couldn’t be processed</h3>
            {admin && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void retry()}
              >
                Retry all
              </button>
            )}
          </div>
          <table className="plain-table" data-testid="failed-uploads">
            <tbody>
              {failed.map((f) => (
                <tr key={f.id}>
                  <td>
                    <code>{f.path}</code>
                    <div className="muted small">
                      {formatDateTime(f.createdAt)} · {f.error ?? 'Unknown error'}
                    </div>
                  </td>
                  <td>
                    {admin && (
                      <button
                        type="button"
                        className="link"
                        disabled={busy}
                        onClick={() => void retry(f.id)}
                      >
                        Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
