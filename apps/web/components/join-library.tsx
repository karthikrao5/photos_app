'use client';

import { createApiClient, errorMessage } from '@photos/api-client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';

const api = createApiClient('');

/** Redeems a library invite code, then opens the library (D13.2). */
async function redeem(code: string): Promise<{ libraryId: string } | { error: string }> {
  try {
    const { data, error } = await api.POST('/api/library-invites/redeem', { body: { code } });
    return data ? { libraryId: data.libraryId } : { error: errorMessage(error) };
  } catch {
    return { error: 'The server could not be reached.' };
  }
}

/** Joins on arrival, for /join/<code> links. */
export function JoinLibrary({ code }: { code: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void redeem(code).then((r) =>
      'libraryId' in r ? router.replace(`/l/${r.libraryId}`) : setError(r.error),
    );
  }, [code, router]);
  if (!error) return <p className="muted">Checking the invite…</p>;
  return (
    <div className="stack">
      <p className="form-error" role="alert" data-testid="join-error">
        {error}
      </p>
      <Link href="/">Go to your photos</Link>
    </div>
  );
}

/** "Join with a code" on /welcome. */
export function JoinWithCodeForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    const r = await redeem(String(new FormData(e.currentTarget).get('code')));
    if ('libraryId' in r) router.replace(`/l/${r.libraryId}`);
    else {
      setError(r.error);
      setPending(false);
    }
  };
  return (
    <form onSubmit={onSubmit} className="stack">
      <label>
        Invite code
        <input name="code" required autoComplete="off" placeholder="XXXX-XXXX-XXXX" />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? 'Joining…' : 'Join'}
      </button>
    </form>
  );
}
