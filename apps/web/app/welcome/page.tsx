import { redirect } from 'next/navigation';
import { AccountMenu } from '@/components/account-menu';
import { CreateLibraryForm } from '@/components/create-library-form';
import { formatDateTime } from '@/lib/format';
import { homeLibrary, requireAccount } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * For an account with no library yet (ADR-0010, D10.3): ask for one, or wait for the one asked
 * for. Joining someone else's library with an invite comes with library invites (ADR-0013).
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
            <label>
              Invite code
              <input disabled placeholder="Not available yet" aria-describedby="join-help" />
            </label>
            <p className="muted small" id="join-help">
              Joining with an invite code isn’t available yet.
            </p>
          </section>
        </>
      )}
    </main>
  );
}
