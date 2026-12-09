import Link from 'next/link';
import type { ReactNode } from 'react';
import { SignOutButton } from '@/components/auth-forms';
import { BackupBanner } from '@/components/backup-banner';
import { Providers } from '@/components/providers';
import { requireOwner } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Every page in this group is owner-only (ADR-0006, D6.1). */
export default async function OwnerLayout({ children }: { children: ReactNode }) {
  await requireOwner();
  return (
    <div className="app-shell">
      <header className="topbar">
        <Link href="/" className="brand">
          Photos
        </Link>
        <nav>
          <Link href="/">Photos</Link>
          <Link href="/status">Status</Link>
          <Link href="/settings">Settings</Link>
          <SignOutButton />
        </nav>
      </header>
      <BackupBanner />
      <div className="app-content">
        <Providers>{children}</Providers>
      </div>
    </div>
  );
}
