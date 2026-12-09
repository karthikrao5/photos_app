import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/auth-forms';
import { getAuthConfig, hasOwnerSession, safeReturnTo } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const returnTo = safeReturnTo((await searchParams).next);
  const config = await getAuthConfig();
  if (config.setupRequired) redirect('/setup');
  if (await hasOwnerSession()) redirect(returnTo);

  return (
    <main className="narrow">
      <h1>Photos</h1>
      <p className="muted">Sign in to your library.</p>
      {config.method.type === 'password' ? (
        <LoginForm returnTo={returnTo} />
      ) : (
        // External identity provider (ADR-0009, D9.2): hand off to its sign-in page.
        <a
          className="button"
          href={`${config.method.startUrl}?next=${encodeURIComponent(returnTo)}`}
        >
          {config.method.label}
        </a>
      )}
    </main>
  );
}
