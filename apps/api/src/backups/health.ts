import type { BackupState } from '@photos/shared';

/** Daily schedule plus slack: no successful backup for this long means overdue (D7.1). */
export const OVERDUE_AFTER_MS = 26 * 60 * 60 * 1000;

export interface RunSummary {
  status: 'running' | 'succeeded' | 'failed';
  startedAt: Date;
  finishedAt: Date | null;
}

export function backupHealth(
  runs: RunSummary[],
  now = new Date(),
): { state: BackupState; lastSuccessAt: Date | null; running: boolean } {
  const sorted = [...runs].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  const lastSuccess = sorted.find((r) => r.status === 'succeeded');
  const lastFinished = sorted.find((r) => r.status !== 'running');
  const running = sorted[0]?.status === 'running';
  const lastSuccessAt = lastSuccess?.finishedAt ?? null;

  let state: BackupState;
  if (lastFinished?.status === 'failed') state = 'failing';
  else if (!lastSuccessAt) state = 'never';
  else if (now.getTime() - lastSuccessAt.getTime() > OVERDUE_AFTER_MS) state = 'overdue';
  else state = 'ok';
  return { state, lastSuccessAt, running };
}
