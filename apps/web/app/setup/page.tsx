import { redirect } from 'next/navigation';
import { SetupForm } from '@/components/auth-forms';
import { getAuthConfig } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** First run (ADR-0009, D9.1): only reachable until the owner password exists. */
export default async function SetupPage() {
  const config = await getAuthConfig();
  if (!config.setupRequired) redirect('/login');

  return (
    <main className="narrow">
      <h1>Welcome</h1>
      <p className="muted">
        Create the owner password. It protects your library on every device you sign in from.
      </p>
      <SetupForm tokenRequired={config.setupTokenRequired} />
    </main>
  );
}
