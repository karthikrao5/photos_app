'use client';

import { createApiClient, errorMessage } from '@photos/api-client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';

const api = createApiClient('');
const MIN_PASSWORD_LENGTH = 12;

function useSubmit() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const run = async (fn: () => Promise<string | null>) => {
    setPending(true);
    setError(null);
    try {
      setError(await fn());
    } catch {
      setError('The server could not be reached.');
    } finally {
      setPending(false);
    }
  };
  return { error, pending, run };
}

export function LoginForm({ returnTo }: { returnTo: string }) {
  const router = useRouter();
  const { error, pending, run } = useSubmit();

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get('password'));
    void run(async () => {
      const { error } = await api.POST('/api/auth/password/login', { body: { password } });
      if (error) return errorMessage(error);
      router.replace(returnTo);
      router.refresh();
      return null;
    });
  };

  return (
    <form onSubmit={onSubmit} className="stack">
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required autoFocus />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}

export function SetupForm({ tokenRequired }: { tokenRequired: boolean }) {
  const router = useRouter();
  const { error, pending, run } = useSubmit();

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password'));
    void run(async () => {
      if (password !== form.get('confirm')) return 'The passwords don’t match.';
      const token = tokenRequired ? String(form.get('token')) : undefined;
      const { error } = await api.POST('/api/auth/password/setup', { body: { password, token } });
      if (error) return errorMessage(error);
      router.replace('/');
      router.refresh();
      return null;
    });
  };

  return (
    <form onSubmit={onSubmit} className="stack">
      {tokenRequired && (
        <label>
          Setup token
          <input name="token" type="password" autoComplete="off" required autoFocus />
          <span className="muted small">
            The SETUP_TOKEN value from the server&apos;s configuration.
          </span>
        </label>
      )}
      <label>
        Password
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
          autoFocus={!tokenRequired}
        />
      </label>
      <label>
        Confirm password
        <input name="confirm" type="password" autoComplete="new-password" required />
      </label>
      <p className="muted small">At least {MIN_PASSWORD_LENGTH} characters.</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? 'Creating…' : 'Create password'}
      </button>
    </form>
  );
}

export function ChangePasswordForm() {
  const { error, pending, run } = useSubmit();
  const [done, setDone] = useState(false);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const newPassword = String(form.get('newPassword'));
    setDone(false);
    void run(async () => {
      if (newPassword !== form.get('confirm')) return 'The new passwords don’t match.';
      const { error } = await api.POST('/api/auth/password/change-password', {
        body: { currentPassword: String(form.get('currentPassword')), newPassword },
      });
      if (error) return errorMessage(error);
      formEl.reset();
      setDone(true);
      return null;
    });
  };

  return (
    <form onSubmit={onSubmit} className="stack">
      <label>
        Current password
        <input name="currentPassword" type="password" autoComplete="current-password" required />
      </label>
      <label>
        New password
        <input
          name="newPassword"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
        />
      </label>
      <label>
        Confirm new password
        <input name="confirm" type="password" autoComplete="new-password" required />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {done && <p className="ok">Password changed. Other devices have been signed out.</p>}
      <button type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}

export function SignOutButton({ everywhere = false }: { everywhere?: boolean }) {
  const router = useRouter();
  const { pending, run } = useSubmit();
  const onClick = () =>
    void run(async () => {
      await api.POST(everywhere ? '/api/auth/logout-all' : '/api/auth/logout');
      router.replace('/login');
      router.refresh();
      return null;
    });
  return (
    <button type="button" onClick={onClick} disabled={pending} className={everywhere ? '' : 'link'}>
      {everywhere ? 'Sign out all devices' : 'Sign out'}
    </button>
  );
}
