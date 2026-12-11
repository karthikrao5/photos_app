import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AnalysisSettings } from '@/components/analysis-settings';
import { FaceSettings } from '@/components/face-settings';
import { LibrarySettingsForm } from '@/components/library-settings';
import { ScanPanel } from '@/components/scan-panel';
import { UploadsPanel } from '@/components/uploads-panel';
import { formatBytes } from '@/lib/format';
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
  const [{ data: settings }, { data: health }] = await Promise.all([
    admin ? api.GET('/api/settings', { cache: 'no-store' }) : Promise.resolve({ data: undefined }),
    api.GET('/api/status', { cache: 'no-store' }),
  ]);
  const usage = health?.usage;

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

      {editor && usage && (
        <section>
          <h2>Storage</h2>
          <p data-testid="storage-usage">
            {formatBytes(usage.usedBytes)} used
            {usage.quotaBytes
              ? ` of ${formatBytes(usage.quotaBytes)} (${Math.min(100, Math.round((usage.usedBytes / usage.quotaBytes) * 100))}%)`
              : ', no limit'}
            .
          </p>
          <p className="muted small">
            Uploaded originals count once each, however many copies you upload. Generated images and
            the library’s folder don’t count.
          </p>
          <UploadsPanel />
        </section>
      )}

      {editor && (
        <section>
          <h2>Photo analysis</h2>
          <AnalysisSettings admin={admin} />
        </section>
      )}

      {editor && (
        <section>
          <h2>Faces</h2>
          <FaceSettings admin={admin} />
        </section>
      )}

      {admin && (
        <section>
          <h2>Library folder</h2>
          {health?.folderReadable === null ? (
            <p className="muted">
              No folder on the server is attached to this library, so there’s nothing to scan.
              Whoever runs the server can attach one with the <code>libraries:attach-folder</code>{' '}
              command.
            </p>
          ) : (
            <ScanPanel />
          )}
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

      <p className="muted small" data-testid="attribution">
        Place names from <a href="https://www.geonames.org">GeoNames</a> (CC BY 4.0), looked up on
        this server: photo locations aren’t sent anywhere.
      </p>
    </main>
  );
}
