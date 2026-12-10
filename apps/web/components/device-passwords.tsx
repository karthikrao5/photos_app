'use client';

import { createApiClient, errorMessage } from '@photos/api-client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { formatAgo } from '@/lib/format';

interface Device {
  id: string;
  label: string;
  libraryName: string | null;
  folderName: string;
  createdAt: string;
  lastUsedAt: string | null;
}
interface Created {
  username: string;
  password: string;
  serverUrl: string;
  folderName: string;
}

const api = createApiClient('');

function CopyField({ label, value, testId }: { label: string; value: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack tight">
      <span className="muted small">{label}</span>
      <div className="row">
        <code className="copy-value" data-testid={testId}>
          {value}
        </code>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            void navigator.clipboard?.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

/**
 * Device passwords for phone backup (ADR-0011, D11.4): create one for a library you can edit,
 * see it once, and revoke any of them.
 */
export function DevicePasswords({
  devices,
  libraries,
}: {
  devices: Device[];
  libraries: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [libraryId, setLibraryId] = useState(libraries[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [revoking, setRevoking] = useState<Device | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { data, error } = await api.POST('/api/device-passwords', { body: { label, libraryId } });
    setBusy(false);
    if (!data) return setError(errorMessage(error));
    setCreated(data);
    setLabel('');
    router.refresh();
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    const { error } = await api.DELETE('/api/device-passwords/{id}', {
      params: { path: { id: revoking.id } },
    });
    setBusy(false);
    if (error) return setError(errorMessage(error));
    setRevoking(null);
    router.refresh();
  };

  return (
    <div className="stack">
      <p className="muted">
        Backup apps such as PhotoSync upload your phone’s photos over WebDAV with a device password.
        It can only add photos to one library: it can’t browse, change or delete anything.
      </p>
      {devices.length > 0 && (
        <table className="plain-table" data-testid="device-passwords">
          <tbody>
            {devices.map((d) => (
              <tr key={d.id}>
                <td>
                  {d.label}
                  <div className="muted small">
                    {d.libraryName ?? 'A library you left'} · Uploads/{d.folderName} ·{' '}
                    {d.lastUsedAt ? `last used ${formatAgo(d.lastUsedAt)}` : 'not used yet'}
                  </div>
                </td>
                <td>
                  <button type="button" className="secondary danger" onClick={() => setRevoking(d)}>
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {libraries.length === 0 ? (
        <p className="muted small">
          You need to be an editor or admin of a library to back up a phone to it.
        </p>
      ) : (
        <form className="row wrap" onSubmit={(e) => void create(e)}>
          <label className="stack tight">
            <span className="muted small">Device name</span>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Kim’s iPhone"
              maxLength={80}
              required
            />
          </label>
          {libraries.length > 1 && (
            <label className="stack tight">
              <span className="muted small">Library</span>
              <select value={libraryId} onChange={(e) => setLibraryId(e.target.value)}>
                {libraries.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="submit" disabled={busy || !label.trim()}>
            Create device password
          </button>
        </form>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {created && (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dp-created">
            <h2 id="dp-created">Set up your backup app</h2>
            <p>
              Enter these in the app’s WebDAV settings.{' '}
              <strong>The password is shown only now</strong>: if you lose it, revoke this one and
              create another.
            </p>
            <CopyField label="Server" value={created.serverUrl} testId="dp-server" />
            <CopyField label="Username" value={created.username} testId="dp-username" />
            <CopyField label="Password" value={created.password} testId="dp-password" />
            <p className="muted small">Photos arrive in Uploads/{created.folderName}.</p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setCreated(null)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {revoking && (
        <div className="dialog-backdrop" onKeyDown={(e) => e.key === 'Escape' && setRevoking(null)}>
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dp-revoke">
            <h2 id="dp-revoke">Revoke “{revoking.label}”?</h2>
            <p>
              Its backup app stops uploading straight away. Photos it already uploaded stay in the
              library.
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => void revoke()}
              >
                Revoke
              </button>
              <button type="button" className="secondary" onClick={() => setRevoking(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
