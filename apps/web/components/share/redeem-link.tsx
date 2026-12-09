'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { viewerApi } from '@/lib/viewer-api';
import { CodeEntry } from './code-entry';

/** /s/i/<code>: opens the invite from the link, then drops the code from the address bar. */
export function RedeemLink({ code }: { code: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void viewerApi.redeem(code).then((r) => {
      if (r.data) router.replace('/s');
      else
        setError(
          r.status === 429
            ? 'Too many tries. Wait a minute and try again.'
            : (r.message ?? 'That link doesn’t work.'),
        );
    });
  }, [code, router]);
  if (!error) return <p className="share-card muted">Opening…</p>;
  return <CodeEntry initialError={error} onDone={() => router.replace('/s')} />;
}
