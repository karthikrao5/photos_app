'use client';

import { createApiClient } from '@photos/api-client';
import type { MeResponse } from '@photos/shared';
import Link from 'next/link';
import { useState } from 'react';
import { UserIcon } from './icons';

const api = createApiClient('');

/** Signs out here, or everywhere, then leaves through the identity provider's sign-out. */
async function signOut(everywhere: boolean) {
  const { data } = await api.POST(everywhere ? '/api/auth/logout-all' : '/api/auth/logout');
  window.location.assign(data?.redirectTo ?? '/signin');
}

/** The signed-in account: switch libraries, sign out (ADR-0011). */
export function AccountMenu({
  me,
  libraryId,
  inSidebar = false,
}: {
  me: MeResponse;
  libraryId?: string;
  /** In the library sidebar: an icon with the name, the menu opening upward. */
  inSidebar?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const run = (everywhere: boolean) => {
    setBusy(true);
    void signOut(everywhere).catch(() => setBusy(false));
  };
  return (
    <details
      className={inSidebar ? 'account-menu in-sidebar' : 'account-menu'}
      data-testid="account-menu"
    >
      <summary title={me.account.email}>
        {inSidebar && (
          <span className="nav-icon">
            <UserIcon />
          </span>
        )}
        <span className={inSidebar ? 'nav-label' : undefined}>
          {me.account.name ?? me.account.email}
        </span>
      </summary>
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
