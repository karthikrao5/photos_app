import Link from 'next/link';
import { serverApi } from '@/lib/api';
import { formatAgo } from '@/lib/format';
import { libraryUrls } from '@/lib/library';

/**
 * Problems that silently stop part of the app, shown on every owner page until fixed: the worker
 * not running (no scans, thumbnails or backups) and the photos folder not reachable (no
 * originals or scans; browsing still works from generated images). Backups have their own
 * banner (BackupBanner). Details are on the Status page.
 */
export async function SystemBanner({ libraryId }: { libraryId: string }) {
  const { data } = await (await serverApi()).GET('/api/status', { cache: 'no-store' });
  if (!data || data.database.status === 'error') return null; // the page itself will fail
  const problems: string[] = [];
  if (data.worker.status === 'error') {
    problems.push(
      data.worker.lastHeartbeatAt
        ? `The background worker stopped ${formatAgo(data.worker.lastHeartbeatAt)}: scans, thumbnails and backups are paused.`
        : 'The background worker isn’t running: scans, thumbnails and backups are paused.',
    );
  }
  if (!data.source.readable) {
    problems.push(
      'The photos folder can’t be read (is the drive or network share connected?). Browsing works from thumbnails; originals and scans are unavailable until it’s back.',
    );
  }
  if (!data.storage.writable) {
    problems.push('Generated images can’t be saved: the data folder isn’t writable.');
  }
  if (!problems.length) return null;
  return (
    <div className="banner warn" role="alert" data-testid="system-banner">
      {problems.join(' ')} <Link href={libraryUrls(libraryId).href('/status')}>Status</Link>
    </div>
  );
}
