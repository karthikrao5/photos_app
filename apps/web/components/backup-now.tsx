'use client';

import { createApiClient, errorMessage } from '@photos/api-client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

const api = createApiClient('');

export function BackupNowButton({ running }: { running: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // While a backup runs, refresh the page every few seconds to pick up the result.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [running, router]);

  const onClick = async () => {
    setPending(true);
    setError(null);
    const { error } = await api.POST('/api/backups');
    setPending(false);
    if (error) setError(errorMessage(error));
    router.refresh();
  };

  return (
    <div className="row">
      <button type="button" onClick={onClick} disabled={pending || running}>
        {running ? 'Backing up…' : 'Back up now'}
      </button>
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}
