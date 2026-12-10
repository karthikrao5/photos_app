import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LibrarySettingsForm } from '@/components/library-settings';
import { ScanPanel } from '@/components/scan-panel';
import { serverApi } from '@/lib/api';
import { libraryUrls } from '@/lib/library';

export const dynamic = 'force-dynamic';

/** Library settings by role (ADR-0013, D13.1): admins change the library, editors share it. */
export default async function SettingsPage({ params }: { params: Promise<{ libraryId: string }> }) {
  const { libraryId } = await params;
  const lib = libraryUrls(libraryId);
  const api = await serverApi(libraryId);
  const { data: library } = await api.GET('/api/libraries/{libraryId}', {
    params: { path: { libraryId } },
    cache: 'no-store',
  });
  if (!library) notFound();
  const admin = library.role === 'admin';
  const editor = admin || library.role === 'editor';
  const { data: settings } = admin
    ? await api.GET('/api/settings', { cache: 'no-store' })
    : { data: undefined };

  return (
    <main className="narrow">
      <h1>Settings</h1>
      <p className="muted">
        {library.name} · you’re {library.role === 'viewer' ? 'a' : 'an'} {library.role}
      </p>

      {admin && settings && (
        <section>
          <h2>Library</h2>
          <LibrarySettingsForm initial={settings} />
        </section>
      )}

      {admin && (
        <section>
          <h2>Members</h2>
          <p className="muted">
            Who can see and curate this library, and invites for new members.{' '}
            <Link href={lib.href('/settings/members')}>Manage members</Link>
          </p>
        </section>
      )}

      {admin && (
        <section>
          <h2>Photos folder</h2>
          <ScanPanel />
        </section>
      )}

      {editor && (
        <section>
          <h2>Sharing</h2>
          <p className="muted">
            Invite codes that let people view chosen albums.{' '}
            <Link href={lib.href('/settings/sharing')}>Manage invites</Link>
          </p>
        </section>
      )}

      {!editor && <p className="muted">Viewers browse the library; there’s nothing to set here.</p>}
    </main>
  );
}
