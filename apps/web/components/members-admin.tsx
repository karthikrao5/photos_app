'use client';

import { errorMessage } from '@photos/api-client';
import type {
  CreatedLibraryInvite,
  LibraryInvite,
  LibraryInvitesResponse,
  MemberRole,
  MembersResponse,
} from '@photos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api } from '@/lib/browser-api';
import { formatDateTime } from '@/lib/format';
import { useToast } from './toasts';

const ROLES: MemberRole[] = ['viewer', 'editor', 'admin'];
const STATUS: Record<LibraryInvite['status'], string> = {
  active: 'Active',
  expired: 'Expired',
  used_up: 'Used up',
  revoked: 'Revoked',
};

/** Members, roles and library invites, for admins (ADR-0013 D13.1–D13.2). */
export function MembersAdmin() {
  const qc = useQueryClient();
  const toast = useToast();
  const members = useQuery({
    queryKey: ['members'],
    queryFn: async (): Promise<MembersResponse> => {
      const { data, error } = await api.GET('/api/members');
      if (!data) throw new Error(errorMessage(error));
      return data;
    },
  });
  const invites = useQuery({
    queryKey: ['library-invites'],
    queryFn: async (): Promise<LibraryInvitesResponse> => {
      const { data, error } = await api.GET('/api/members/invites');
      if (!data) throw new Error(errorMessage(error));
      return data;
    },
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ['library-invites'] });
  };
  const [created, setCreated] = useState<CreatedLibraryInvite | null>(null);

  const setRole = async (accountId: string, role: MemberRole, who: string) => {
    const { error } = await api.PATCH('/api/members/{accountId}', {
      params: { path: { accountId } },
      body: { role },
    });
    if (error) return toast({ message: errorMessage(error), tone: 'error' });
    toast({ message: `${who} is now ${role === 'viewer' ? 'a' : 'an'} ${role}` });
    refresh();
  };
  const remove = async (accountId: string, who: string) => {
    if (!confirm(`Remove ${who} from this library? They lose access straight away.`)) return;
    const { error } = await api.DELETE('/api/members/{accountId}', {
      params: { path: { accountId } },
    });
    if (error) return toast({ message: errorMessage(error), tone: 'error' });
    toast({ message: `Removed ${who}` });
    refresh();
  };
  const revoke = async (id: string) => {
    const { error } = await api.DELETE('/api/members/invites/{id}', { params: { path: { id } } });
    if (error) return toast({ message: errorMessage(error), tone: 'error' });
    toast({ message: 'Invite revoked: nobody new can join with it' });
    refresh();
  };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: `Copied ${what}` });
    } catch {
      toast({
        message: 'Copying is blocked by the browser; select and copy it instead.',
        tone: 'error',
      });
    }
  };

  return (
    <div className="stack">
      <section>
        <h2>Members</h2>
        <table className="plain-table" data-testid="members">
          <tbody>
            {members.data?.members.map((m) => {
              const who = m.name ?? m.email;
              return (
                <tr key={m.accountId} data-testid={`member-${m.email}`}>
                  <td>
                    {who}
                    {m.you && <span className="muted"> (you)</span>}
                    {m.name && <div className="muted small">{m.email}</div>}
                  </td>
                  <td>
                    <select
                      aria-label={`Role of ${who}`}
                      value={m.role}
                      onChange={(e) => void setRole(m.accountId, e.target.value as MemberRole, who)}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="muted small">joined {formatDateTime(m.joinedAt)}</td>
                  <td>
                    {!m.you && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => void remove(m.accountId, who)}
                      >
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2>Invite someone</h2>
        <p className="muted">
          An invite is a code and a link. Whoever opens it signs in or creates an account, and joins
          with the role you pick.
        </p>
        {created ? (
          <div className="stack" data-testid="created-invite">
            <p>
              Send this to the person you’re inviting. It’s shown only now: the app keeps just a
              fingerprint of it.
            </p>
            <p className="code-once" data-testid="invite-code">
              {created.code}
            </p>
            <p className="small" data-testid="invite-link">
              <code>{created.link}</code>
            </p>
            <div className="row tight">
              <button type="button" onClick={() => void copy(created.link, 'the link')}>
                Copy link
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => void copy(created.code, 'the code')}
              >
                Copy code
              </button>
              <button type="button" className="secondary" onClick={() => setCreated(null)}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <CreateInviteForm
            onCreated={(c) => {
              setCreated(c);
              refresh();
            }}
          />
        )}
      </section>

      <section>
        <h2>Invites</h2>
        {invites.data?.invites.length === 0 && <p className="muted">No invites yet.</p>}
        <table className="plain-table" data-testid="invites">
          <tbody>
            {invites.data?.invites.map((inv) => (
              <tr key={inv.id}>
                <td>
                  {inv.role}
                  <div className="muted small">
                    by {inv.createdBy ?? 'a former member'}, {formatDateTime(inv.createdAt)}
                  </div>
                </td>
                <td>
                  {STATUS[inv.status]}
                  <div className="muted small">
                    {inv.status === 'active' && `until ${formatDateTime(inv.expiresAt)} · `}
                    {inv.uses} of {inv.maxUses ?? '∞'} used
                  </div>
                </td>
                <td className="small">
                  {inv.joined.length > 0 &&
                    `Joined: ${inv.joined.map((j) => j.name ?? 'a former member').join(', ')}`}
                </td>
                <td>
                  {inv.status === 'active' && (
                    <button type="button" className="link" onClick={() => void revoke(inv.id)}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function CreateInviteForm({ onCreated }: { onCreated: (c: CreatedLibraryInvite) => void }) {
  const [role, setRole] = useState<MemberRole>('viewer');
  const [expiry, setExpiry] = useState('7');
  const [customDays, setCustomDays] = useState('14');
  const [uses, setUses] = useState('1');
  const [customUses, setCustomUses] = useState('5');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const expiresInDays = Number(expiry === 'custom' ? customDays : expiry);
    const maxUses = uses === 'unlimited' ? null : Number(uses === 'custom' ? customUses : uses);
    const { data, error } = await api.POST('/api/members/invites', {
      body: { role, expiresInDays, maxUses },
    });
    setBusy(false);
    if (!data) return setError(errorMessage(error));
    onCreated(data);
  };

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="stack">
      <div className="row tight wrap">
        <label>
          Role
          <select value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
            <option value="viewer">Viewer: browses and downloads</option>
            <option value="editor">Editor: also curates and shares</option>
            <option value="admin">Admin: also runs the library</option>
          </select>
        </label>
        <label>
          Expires after
          <select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="custom">Custom…</option>
          </select>
        </label>
        {expiry === 'custom' && (
          <label>
            Days
            <input
              type="number"
              min={1}
              max={365}
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
            />
          </label>
        )}
        <label>
          Can be used
          <select value={uses} onChange={(e) => setUses(e.target.value)}>
            <option value="1">Once</option>
            <option value="custom">A number of times…</option>
            <option value="unlimited">Any number of times</option>
          </select>
        </label>
        {uses === 'custom' && (
          <label>
            Times
            <input
              type="number"
              min={1}
              max={1000}
              value={customUses}
              onChange={(e) => setCustomUses(e.target.value)}
            />
          </label>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create invite'}
        </button>
      </div>
    </form>
  );
}
