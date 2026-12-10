'use client';

import { createApiClient } from '@photos/api-client';
import type { MeResponse } from '@photos/shared';
import Link from 'next/link';
import { useState } from 'react';

const api = createApiClient('');

/** Signs out here, or everywhere, then leaves through the identity provider's sign-out. */
async function signOut(everywhere: boolean) {
  const { data } = await api.POST(everywhere ? '/api/auth/logout-all' : '/api/auth/logout');
  window.location.assign(data?.redirectTo ?? '/signin');
}

/** The signed-in account: switch libraries, sign out (ADR-0011). */
export function AccountMenu({ me, libraryId }: { me: MeResponse; libraryId?: string }) {
  const [busy, setBusy] = useState(false);
  const run = (everywhere: boolean) => {
    setBusy(true);
    void signOut(everywhere).catch(() => setBusy(false));
  };
  return (
    <details className="account-menu" data-testid="account-menu">
      <summary>{me.account.name ?? me.account.email}</summary>
      <div className="menu">
        <p className="muted small">{me.account.email}</p>
        {me.libraries.length > 1 && (
          <ul className="plain" aria-label="Libraries">
            {me.libraries.map((l) => (
              <li key={l.id}>
                <Link href={`/l/${l.id}`} aria-current={l.id === libraryId ? 'page' : undefined}>
                  {l.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href="/account">Account</Link>
        <button type="button" className="link" disabled={busy} onClick={() => run(false)}>
          Sign out
        </button>
        <button
          type="button"
          className="link"
          disabled={busy}
          onClick={() => run(true)}
          data-testid="sign-out-everywhere"
        >
          Sign out all devices
        </button>
      </div>
    </details>
  );
}

/** "Sign out all devices" (D11.3), on the account page. */
export function SignOutEverywhereButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void signOut(true).catch(() => setBusy(false));
      }}
    >
      Sign out all devices
    </button>
  );
}
