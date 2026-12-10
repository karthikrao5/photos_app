'use client';

import { createApiClient, errorMessage } from '@photos/api-client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Leave, with a confirmation; disabled with the reason for the last admin (D13.3). */
export function LeaveLibraryButton({
  libraryId,
  name,
  blocked,
}: {
  libraryId: string;
  name: string;
  blocked: string | null;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (blocked) {
    return (
      <span className="stack tight">
        <button type="button" className="secondary" disabled aria-describedby={`why-${libraryId}`}>
          Leave
        </button>
        <span className="muted small" id={`why-${libraryId}`}>
          {blocked}
        </span>
      </span>
    );
  }

  const leave = async () => {
    setBusy(true);
    setError(null);
    const api = createApiClient('', { libraryId });
    try {
      const { error } = await api.POST('/api/leave');
      if (error) {
        setError(errorMessage(error));
        setBusy(false);
        return;
      }
      setConfirming(false);
      router.refresh();
    } catch {
      setError('The server could not be reached.');
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="secondary danger" onClick={() => setConfirming(true)}>
        Leave
      </button>
      {confirming && (
        <div
          className="dialog-backdrop"
          onKeyDown={(e) => e.key === 'Escape' && !busy && setConfirming(false)}
        >
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`leave-${libraryId}`}
          >
            <h2 id={`leave-${libraryId}`}>Leave “{name}”?</h2>
            <p>
              You’ll lose access to its photos straight away, on every device. Your past changes
              stay in its history. To come back, you’ll need a new invite.
            </p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" className="danger" disabled={busy} onClick={() => void leave()}>
                {busy ? 'Leaving…' : 'Leave library'}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
