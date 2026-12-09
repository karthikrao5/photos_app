'use client';

import { useState } from 'react';
import { viewerApi } from '@/lib/viewer-api';

/** Typed code entry (D9.4). Matching ignores case and dashes. */
export function CodeEntry({
  onDone,
  initialError,
}: {
  onDone: () => void;
  initialError?: string | null;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="share-card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await viewerApi.redeem(code);
        setBusy(false);
        if (r.status === 429) return setError('Too many tries. Wait a minute and try again.');
        if (!r.data) return setError(r.message ?? 'That code doesn’t work.');
        onDone();
      }}
    >
      <h1>Shared photos</h1>
      <p className="muted">Enter the invite code you were given.</p>
      <input
        autoFocus
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        aria-label="Invite code"
        placeholder="XXXX-XXXX-XXXX"
        className="code-input"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <button type="submit" disabled={busy || code.replace(/[\s-]/g, '').length < 12}>
        {busy ? 'Opening…' : 'Open'}
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
