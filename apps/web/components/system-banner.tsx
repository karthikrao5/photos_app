import { serverApi } from '@/lib/api';
import { formatAgo, formatBytes } from '@/lib/format';

/**
 * Problems that silently stop part of this library, shown on every page until fixed: the
 * background worker stopped (no scans, uploads or new thumbnails), the indexed folder
 * unreachable, uploads that failed processing (ADR-0012, D12.4), and storage nearly full
 * (ADR-0010, D10.4; admins and editors).
 */
export async function SystemBanner({ libraryId }: { libraryId: string }) {
  const { data } = await (await serverApi(libraryId)).GET('/api/status', { cache: 'no-store' });
  if (!data) return null;
  const problems: string[] = [];
  if (data.processing === 'stopped') {
    problems.push(
      data.workerLastSeenAt
        ? `Processing stopped ${formatAgo(data.workerLastSeenAt)}: scans, uploads and new thumbnails are paused.`
        : 'Processing isn’t running: scans, uploads and new thumbnails are paused.',
    );
  }
  if (data.folderReadable === false) {
    problems.push(
      'The library’s folder can’t be read. Browsing works from thumbnails; its originals and scans are unavailable until it’s back.',
    );
  }
  if (data.uploadsFailed > 0) {
    problems.push(
      `${data.uploadsFailed.toLocaleString()} upload${data.uploadsFailed === 1 ? '' : 's'} couldn’t be processed. The originals are kept; an admin can retry in Settings.`,
    );
  }
  const u = data.usage;
  if (u?.quotaBytes && u.usedBytes >= 0.9 * u.quotaBytes) {
    problems.push(
      u.usedBytes >= u.quotaBytes
        ? `Storage is full (${formatBytes(u.usedBytes)} of ${formatBytes(u.quotaBytes)}): new uploads are refused.`
        : `Storage is nearly full: ${formatBytes(u.usedBytes)} of ${formatBytes(u.quotaBytes)} used.`,
    );
  }
  if (!problems.length) return null;
  return (
    <div className="banner warn" role="alert" data-testid="system-banner">
      {problems.join(' ')}
    </div>
  );
}
