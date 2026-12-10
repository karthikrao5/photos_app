import { redirect } from 'next/navigation';
import { AccountMenu } from '@/components/account-menu';
import { CreateLibraryForm } from '@/components/create-library-form';
import { JoinWithCodeForm } from '@/components/join-library';
import { formatDateTime } from '@/lib/format';
import { homeLibrary, requireAccount } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * For an account with no library yet (ADR-0010 D10.2–D10.3): join one with an invite code, or
 * ask for one of your own and wait for it.
 */
export default async function WelcomePage() {
  const me = await requireAccount('/welcome');
  const home = homeLibrary(me);
  if (home) redirect(`/l/${home}`);
  const pending = me.pending[0];

  return (
    <main className="narrow">
      <div className="row spread">
        <h1>Welcome</h1>
        <AccountMenu me={me} />
      </div>
      {pending ? (
        <section data-testid="library-pending">
          <h2>{pending.name}</h2>
          <p>
            Your library is waiting for approval by whoever runs this server, since{' '}
            {formatDateTime(pending.createdAt)}. Reload this page to check.
          </p>
        </section>
      ) : (
        <>
          <section>
            <h2>Create a library</h2>
            <p className="muted">
              A library holds your photos. Whoever runs this server approves new libraries before
              they open.
            </p>
            <CreateLibraryForm />
          </section>
          <section>
            <h2>Join a library</h2>
            <p className="muted">Someone who runs a library can give you a code or link.</p>
            <JoinWithCodeForm />
          </section>
        </>
      )}
    </main>
  );
}
