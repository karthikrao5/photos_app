import Link from 'next/link';
import { AccountMenu, SignOutEverywhereButton } from '@/components/account-menu';
import { DevicePasswords } from '@/components/device-passwords';
import { LeaveLibraryButton } from '@/components/leave-library';
import { serverApi } from '@/lib/api';
import { requireAccount } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Your account: the libraries you belong to, leaving them (D13.3), and your devices. */
export default async function AccountPage() {
  const me = await requireAccount('/account');
  // The last admin can't leave (D13.1): count the admins of libraries you run.
  const soleAdmin = new Set<string>();
  const devices =
    (await (await serverApi()).GET('/api/device-passwords', { cache: 'no-store' })).data
      ?.devicePasswords ?? [];
  await Promise.all(
    me.libraries
      .filter((l) => l.role === 'admin')
      .map(async (l) => {
        const { data } = await (await serverApi(l.id)).GET('/api/members', { cache: 'no-store' });
        if (data && data.members.filter((m) => m.role === 'admin').length <= 1) soleAdmin.add(l.id);
      }),
  );

  return (
    <main className="narrow">
      <div className="row spread">
        <h1>Account</h1>
        <AccountMenu me={me} />
      </div>
      <p className="muted">{me.account.email}</p>

      <section>
        <h2>Libraries</h2>
        {me.libraries.length === 0 ? (
          <p className="muted">
            You don’t belong to any library. <Link href="/welcome">Join or create one</Link>.
          </p>
        ) : (
          <table className="plain-table" data-testid="account-libraries">
            <tbody>
              {me.libraries.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link href={`/l/${l.id}`}>{l.name}</Link>
                  </td>
                  <td className="muted">{l.role}</td>
                  <td>
                    <LeaveLibraryButton
                      libraryId={l.id}
                      name={l.name}
                      blocked={
                        soleAdmin.has(l.id)
                          ? 'You’re the only admin. Make another member an admin before you leave.'
                          : null
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Phone backup</h2>
        <DevicePasswords
          devices={devices}
          libraries={me.libraries
            .filter((l) => l.role !== 'viewer')
            .map((l) => ({ id: l.id, name: l.name }))}
        />
      </section>

      <section>
        <h2>Sessions</h2>
        <p className="muted">Sign out everywhere, including this browser.</p>
        <SignOutEverywhereButton />
      </section>
    </main>
  );
}
