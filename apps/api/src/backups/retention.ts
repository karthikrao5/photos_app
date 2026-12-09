import type { BackupFile } from './files.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Always keep at least this many completed backups, however old (ADR-0007, D7.1). */
export const MIN_KEEP = 3;
/** Leftovers of interrupted backups are removed once they're clearly abandoned. */
const PARTIAL_GRACE_MS = DAY_MS;

/**
 * Which backup files to delete: completed backups older than the retention window (beyond the
 * newest MIN_KEEP), and abandoned partial files. Only files parsed as ours are ever considered.
 */
export function selectForDeletion(
  files: BackupFile[],
  now: Date,
  retentionDays: number,
): BackupFile[] {
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  const done = files
    .filter((f) => !f.partial)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const expired = done.slice(MIN_KEEP).filter((f) => f.createdAt.getTime() < cutoff);
  const abandoned = files.filter(
    (f) => f.partial && now.getTime() - f.createdAt.getTime() > PARTIAL_GRACE_MS,
  );
  return [...expired, ...abandoned];
}
