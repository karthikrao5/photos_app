import { serverApi } from '@/lib/api';

export const dynamic = 'force-dynamic';

type Status = Awaited<ReturnType<typeof loadStatus>>;

async function loadStatus() {
  try {
    const { data, error } = await serverApi().GET('/api/status', { cache: 'no-store' });
    return error ? null : (data ?? null);
  } catch {
    return null;
  }
}

function Badge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{status}</span>;
}

function Rows({ s }: { s: NonNullable<Status> }) {
  return (
    <tbody>
      <tr>
        <th>Database</th>
        <td>
          <Badge status={s.database.status} />
        </td>
        <td className="muted">
          {s.database.latencyMs !== null ? `${s.database.latencyMs} ms` : s.database.error}
        </td>
      </tr>
      <tr>
        <th>Worker</th>
        <td>
          <Badge status={s.worker.status} />
        </td>
        <td className="muted">
          {s.worker.lastHeartbeatAt
            ? `last heartbeat ${new Date(s.worker.lastHeartbeatAt).toLocaleString()}`
            : 'no heartbeat yet'}
        </td>
      </tr>
      <tr>
        <th>Originals</th>
        <td>
          <Badge status={s.source.status} />
        </td>
        <td className="muted">
          <code>{s.source.path}</code>
          {!s.source.readable && ' is not reachable'}
          {s.source.writable && ' is writable: mount it read-only'}
          {s.source.readable && !s.source.writable && ' (read-only)'}
        </td>
      </tr>
      <tr>
        <th>Storage</th>
        <td>
          <Badge status={s.storage.status} />
        </td>
        <td className="muted">
          <code>{s.storage.path}</code>
          {s.storage.writable ? ' (writable)' : ' is not writable'}
        </td>
      </tr>
    </tbody>
  );
}

export default async function Home() {
  const status = await loadStatus();
  return (
    <main>
      <h1>Photos</h1>
      <p className="muted">
        System status
        {status && (
          <>
            {' '}
            · <Badge status={status.status} /> · version {status.version}
          </>
        )}
      </p>
      {status ? (
        <table>
          <Rows s={status} />
        </table>
      ) : (
        <p className="error">The API is not reachable.</p>
      )}
    </main>
  );
}
