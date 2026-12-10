import { redirect } from 'next/navigation';
import { currentAccount, safeReturnTo } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Why the last attempt didn't sign in (the API's callback sends ?error=). */
const ERRORS: Record<string, string> = {
  email_unverified:
    'Confirm your email address first: open the link in the email the sign-in service sent you, then try again.',
  denied: 'Sign-in was cancelled.',
  disabled: 'This account is disabled. Ask whoever runs this server.',
  failed: 'Sign-in didn’t complete. Try again.',
};

/**
 * Sign-in and sign-up both go to the identity provider (ADR-0011, D11.1): this app never sees
 * a password.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeReturnTo(params.next);
  if (await currentAccount()) redirect(next);
  const error = typeof params.error === 'string' ? params.error : null;
  const start = (intent: 'signin' | 'signup') =>
    `/api/auth/start?intent=${intent}&next=${encodeURIComponent(next)}`;

  return (
    <main className="narrow">
      <h1>Photos</h1>
      {error && (
        <p className="form-error" role="alert" data-testid="signin-error">
          {ERRORS[error] ?? ERRORS.failed}
        </p>
      )}
      <div className="stack">
        <a className="button" href={start('signin')} data-testid="signin">
          {error === 'email_unverified' ? 'Try again' : 'Sign in'}
        </a>
        <a className="button secondary" href={start('signup')} data-testid="signup">
          Create account
        </a>
      </div>
    </main>
  );
}
