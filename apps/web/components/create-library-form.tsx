'use client';

import { createApiClient, errorMessage } from '@photos/api-client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';

const api = createApiClient('');

export function CreateLibraryForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name'));
    setPending(true);
    setError(null);
    try {
      const { error } = await api.POST('/api/libraries', { body: { name } });
      if (error) setError(errorMessage(error));
      else router.refresh();
    } catch {
      setError('The server could not be reached.');
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={onSubmit} className="stack">
      <label>
        Name
        <input name="name" required maxLength={100} placeholder="Family photos" autoFocus />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? 'Sending…' : 'Ask for this library'}
      </button>
    </form>
  );
}
