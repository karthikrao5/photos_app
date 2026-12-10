import { BackupNowButton } from '@/components/backup-now';
import { serverApi } from '@/lib/api';
import { formatAgo, formatBytes, formatDateTime } from '@/lib/format';

const stateText = {
  ok: 'Backups are up to date.',
  never: 'No backup has completed yet.',
  overdue: 'Backups are overdue.',
  failing: 'The last backup failed.',
} as const;

export default async function BackupsPage() {
  const { data } = await (await serverApi()).GET('/api/backups', { cache: 'no-store' });
  if (!data) return <main className="error">Could not load backups.</main>;

  return (
    <main>
      <h1>Backups</h1>
      <p className={data.state === 'ok' ? 'ok' : data.state === 'failing' ? 'error' : 'degraded'}>
        {stateText[data.state]} Last successful backup: {formatAgo(data.lastSuccessAt)}.
      </p>
      <p className="muted small">
        Schedule <code>{data.schedule}</code> · keeps {data.retentionDays} days (and always the
        newest 3) · restore steps in <code>docs/operations/restore.md</code>
      </p>
      <BackupNowButton running={data.running} />

      <table>
        <thead>
          <tr>
            <th>Started</th>
            <th>Result</th>
            <th>File</th>
            <th>Size</th>
          </tr>
        </thead>
        <tbody>
          {data.runs.map((r) => (
            <tr key={r.id}>
              <td>
                {formatDateTime(r.startedAt)}
                <div className="muted small">{r.trigger}</div>
              </td>
              <td>
                <span
                  className={`badge ${r.status === 'succeeded' ? 'ok' : r.status === 'failed' ? 'error' : 'degraded'}`}
                >
                  {r.status}
                </span>
                {r.error && <div className="error small">{r.error}</div>}
              </td>
              <td className="small">
                <code>{r.fileName}</code>
                {r.pruned && <div className="muted">removed by retention</div>}
              </td>
              <td className="small">{formatBytes(r.sizeBytes)}</td>
            </tr>
          ))}
          {data.runs.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                No backups yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </main>
  );
}
