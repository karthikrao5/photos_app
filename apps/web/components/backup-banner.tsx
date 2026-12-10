import Link from 'next/link';
import { serverApi } from '@/lib/api';
import { formatAgo } from '@/lib/format';
import { libraryUrls } from '@/lib/library';

/**
 * Shown on every owner page while backups aren't healthy (ADR-0007, D7.1: "flags a failed or
 * overdue backup prominently"). Not dismissible: it goes away when a backup succeeds.
 */
export async function BackupBanner({ libraryId }: { libraryId: string }) {
  const { data } = await (await serverApi()).GET('/api/backups', { cache: 'no-store' });
  if (!data || data.state === 'ok') return null;

  const message = {
    failing: 'The last database backup failed.',
    overdue: `No successful backup ${formatAgo(data.lastSuccessAt)}.`,
    never: data.running
      ? 'The first database backup is running…'
      : 'No database backup has completed yet.',
  }[data.state];

  return (
    <div
      className={`banner ${data.state === 'never' && data.running ? 'info' : 'warn'}`}
      role="alert"
    >
      {message} Your curation exists only in the database until it is backed up.{' '}
      <Link href={libraryUrls(libraryId).href('/settings/backups')}>Backups</Link>
    </div>
  );
}
