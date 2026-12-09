'use client';

import { errorMessage } from '@photos/api-client';
import type { InviteSummary } from '@photos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAlbums } from '@/components/photos/album-picker';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { formatDateTime } from '@/lib/format';

/** A date input's value (YYYY-MM-DD) as the end of that local day, in ISO. */
const endOfDay = (d: string) => (d ? new Date(`${d}T23:59:59`).toISOString() : null);

/**
 * Share invites (ADR-0009 D9.3–D9.5): one per person, each granting chosen albums. The code is
 * shown once; deleting an invite cuts that person off on their next request.
 */
export function SharingSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['invites'],
    queryFn: async () => (await api.GET('/api/invites')).data ?? null,
  });
  const [created, setCreated] = useState<{ code: string; link: string; label: string } | null>(
    null,
  );
  const [editing, setEditing] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['invites'] });

  if (q.isPending) return <p className="muted">Loading…</p>;
  if (!q.data) return <p className="form-error">Could not load invites.</p>;
  const { enabled, invites } = q.data;

  return (
    <div className="stack">
      {!enabled && (
        <div className="notice" data-testid="sharing-off">
          <strong>Sharing is off.</strong> Invite links and the share pages don&apos;t work until
          the server is started with <code>SHARING_ENABLED=true</code>. See the README for how to
          expose only the share pages to the internet.
        </div>
      )}
      <p className="muted">
        Give each person their own invite. They open albums you choose, by link or by typing the
        code, and see previews, titles, captions, dates and people — never tags, locations, file
        names or originals.
      </p>

      {created && (
        <div className="notice created-code" data-testid="created-code">
          <p>
            Invite for <strong>{created.label}</strong>. Copy it now: the code is shown only once.
          </p>
          <div className="row tight">
            <code className="invite-code">{created.code}</code>
            <button
              type="button"
              className="secondary"
              onClick={() => void copy(created.code, 'code')}
            >
              Copy code
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => void copy(`${window.location.origin}${created.link}`, 'link')}
            >
              Copy link
            </button>
          </div>
          <p className="muted small">
            Link: {typeof window !== 'undefined' ? window.location.origin : ''}
            {created.link}
          </p>
          <button type="button" className="link" onClick={() => setCreated(null)}>
            Done
          </button>
        </div>
      )}

      <section>
        <h2>New invite</h2>
        <InviteForm
          submitLabel="Create invite"
          onSubmit={async (v) => {
            const { data, error } = await api.POST('/api/invites', { body: v });
            if (error || !data) return errorMessage(error);
            setCreated({ code: data.code, link: data.link, label: data.invite.label });
            refresh();
            return null;
          }}
        />
      </section>

      <section>
        <h2>Invites</h2>
        {invites.length === 0 && <p className="muted">No invites yet.</p>}
        <ul className="invite-list">
          {invites.map((inv) => (
            <li key={inv.id} data-testid="invite" className={inv.expired ? 'expired' : ''}>
              <div className="row tight invite-head">
                <strong>{inv.label}</strong>
                {inv.expired && <span className="badge">expired</span>}
                <span className="muted small">
                  {inv.expiresAt
                    ? `${inv.expired ? 'expired' : 'expires'} ${formatDateTime(inv.expiresAt)}`
                    : 'no expiry'}
                  {' · '}
                  {inv.lastUsedAt ? `last used ${formatDateTime(inv.lastUsedAt)}` : 'never used'}
                </span>
              </div>
              <div className="small">
                {inv.albums.map((a) => a.title).join(', ') || <em>no albums</em>}
              </div>
              {editing === inv.id ? (
                <InviteForm
                  initial={inv}
                  submitLabel="Save"
                  onCancel={() => setEditing(null)}
                  onSubmit={async (v) => {
                    const { error } = await api.PATCH('/api/invites/{id}', {
                      params: { path: { id: inv.id } },
                      body: v,
                    });
                    if (error) return errorMessage(error);
                    setEditing(null);
                    refresh();
                    return null;
                  }}
                />
              ) : (
                <div className="row tight">
                  <button type="button" className="link" onClick={() => setEditing(inv.id)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="link danger-link"
                    onClick={async () => {
                      if (
                        !confirm(
                          `Delete the invite for ${inv.label}? They lose access immediately.`,
                        )
                      )
                        return;
                      const { error } = await api.DELETE('/api/invites/{id}', {
                        params: { path: { id: inv.id } },
                      });
                      if (error) return toast({ message: errorMessage(error), tone: 'error' });
                      toast({ message: `Deleted the invite for ${inv.label}` });
                      refresh();
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: `Copied ${what}` });
    } catch {
      toast({
        message: 'Copying is blocked by the browser; select and copy it instead.',
        tone: 'error',
      });
    }
  }
}

function InviteForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: InviteSummary;
  submitLabel: string;
  onSubmit: (v: {
    label: string;
    albumIds: string[];
    expiresAt: string | null;
  }) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const albums = useAlbums();
  const [label, setLabel] = useState(initial?.label ?? '');
  const [ids, setIds] = useState<Set<string>>(new Set(initial?.albums.map((a) => a.id) ?? []));
  const [expiry, setExpiry] = useState(initial?.expiresAt ? initial.expiresAt.slice(0, 10) : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="stack tight invite-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const err = await onSubmit({ label, albumIds: [...ids], expiresAt: endOfDay(expiry) });
        setBusy(false);
        setError(err);
        if (!err && !initial) {
          setLabel('');
          setIds(new Set());
          setExpiry('');
        }
      }}
    >
      <label>
        Who is it for?
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g. Mom"
          aria-label="Invite label"
        />
      </label>
      <fieldset>
        <legend>Albums</legend>
        {albums.data?.length === 0 && <p className="muted small">Create an album first.</p>}
        <div className="album-checks">
          {albums.data?.map((a) => (
            <label key={a.id} className="inline-label">
              <input
                type="checkbox"
                checked={ids.has(a.id)}
                onChange={(e) =>
                  setIds((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.add(a.id);
                    else n.delete(a.id);
                    return n;
                  })
                }
              />
              {a.title}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        Expires (optional)
        <input
          type="date"
          value={expiry}
          onChange={(e) => setExpiry(e.target.value)}
          aria-label="Expiry date"
        />
      </label>
      <div className="row tight">
        <button type="submit" disabled={busy || !label.trim() || ids.size === 0}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
        {error && <span className="form-error">{error}</span>}
      </div>
    </form>
  );
}
