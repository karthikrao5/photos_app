'use client';

import { errorMessage } from '@photos/api-client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/browser-api';

type Status = NonNullable<Awaited<ReturnType<typeof load>>>;
const load = async () => (await api.GET('/api/faces', { cache: 'no-store' })).data;

/** Face recognition in Settings (ADR-0016, D16.1): admins switch it on or off. */
export function FaceSettings({ admin }: { admin: boolean }) {
  const [s, setS] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = useCallback(async () => setS((await load()) ?? null), []);

  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  if (!s) return <p className="muted">Loading…</p>;
  return (
    <div className="stack" data-testid="face-settings">
      <p className="muted small">
        Face recognition finds faces in every photo and groups faces that look alike, so you can
        name a person once and find all their photos. It runs on this server: faces are never sent
        to an outside service. Switching it off deletes all face data; people you added to photos
        yourself stay.
      </p>
      {admin && (
        <label className="row">
          <input
            type="checkbox"
            checked={s.enabled}
            disabled={busy}
            data-testid="faces-enabled"
            onChange={async (e) => {
              const enabled = e.target.checked;
              if (
                !enabled &&
                !confirm(
                  'Switch face recognition off? All detected faces, face groups and their names are deleted. People you added to photos yourself stay.',
                )
              ) {
                return;
              }
              setBusy(true);
              setMessage(null);
              const { error } = await api.PUT('/api/faces', { body: { enabled } });
              setBusy(false);
              setMessage(
                error
                  ? { ok: false, text: errorMessage(error) }
                  : {
                      ok: true,
                      text: enabled
                        ? 'Face recognition is on; faces are found in the background.'
                        : 'Face recognition is off; its data was deleted.',
                    },
              );
              await refresh();
            }}
          />
          Recognize faces in this library
        </label>
      )}
      {s.enabled ? (
        <p data-testid="faces-progress">
          {s.done.toLocaleString()} of {s.total.toLocaleString()} photos checked for faces;{' '}
          {s.faces.toLocaleString()} faces in {s.groups.toLocaleString()} groups.
        </p>
      ) : (
        <p className="muted" data-testid="faces-off">
          Face recognition is off for this library.
        </p>
      )}
      {message && (
        <p className={message.ok ? 'ok' : 'error'} role="status">
          {message.text}
        </p>
      )}
    </div>
  );
}
