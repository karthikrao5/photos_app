import Link from 'next/link';
import { ChangePasswordForm, SignOutButton } from '@/components/auth-forms';
import { LibrarySettingsForm } from '@/components/library-settings';
import { serverApi } from '@/lib/api';
import { getAuthConfig } from '@/lib/auth';
import { libraryUrls } from '@/lib/library';

export default async function SettingsPage({ params }: { params: Promise<{ libraryId: string }> }) {
  const { libraryId } = await params;
  const lib = libraryUrls(libraryId);
  const config = await getAuthConfig();
  const { data: library } = await (
    await serverApi(libraryId)
  ).GET('/api/settings', { cache: 'no-store' });
  return (
    <main className="narrow">
      <h1>Settings</h1>

      {library && (
        <section>
          <h2>Library</h2>
          <LibrarySettingsForm initial={library} />
        </section>
      )}

      <section>
        <h2>Backups</h2>
        <p className="muted">
          Daily database backups and restore.{' '}
          <Link href={lib.href('/settings/backups')}>Manage backups</Link>
        </p>
      </section>

      <section>
        <h2>Sharing</h2>
        <p className="muted">
          Invite codes that let people view chosen albums.{' '}
          <Link href={lib.href('/settings/sharing')}>Manage invites</Link>
        </p>
      </section>

      {config.method.type === 'password' && (
        <section>
          <h2>Password</h2>
          <ChangePasswordForm />
        </section>
      )}

      <section>
        <h2>Devices</h2>
        <p className="muted">Sign out everywhere, including this browser.</p>
        <SignOutButton everywhere />
      </section>
    </main>
  );
}
