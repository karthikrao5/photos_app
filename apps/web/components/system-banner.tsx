import { serverApi } from '@/lib/api';
import { formatAgo } from '@/lib/format';

/**
 * Problems that silently stop part of this library, shown on every page until fixed: the
 * background worker stopped (no scans or new thumbnails) and the indexed folder unreachable.
 */
export async function SystemBanner({ libraryId }: { libraryId: string }) {
  const { data } = await (await serverApi(libraryId)).GET('/api/status', { cache: 'no-store' });
  if (!data) return null;
  const problems: string[] = [];
  if (data.processing === 'stopped') {
    problems.push(
      data.workerLastSeenAt
        ? `Processing stopped ${formatAgo(data.workerLastSeenAt)}: scans and new thumbnails are paused.`
        : 'Processing isn’t running: scans and new thumbnails are paused.',
    );
  }
  if (data.folderReadable === false) {
    problems.push(
      'The photos folder can’t be read. Browsing works from thumbnails; originals and scans are unavailable until it’s back.',
    );
  }
  if (!problems.length) return null;
  return (
    <div className="banner warn" role="alert" data-testid="system-banner">
      {problems.join(' ')}
    </div>
  );
}
