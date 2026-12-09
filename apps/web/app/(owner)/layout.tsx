import Link from 'next/link';
import { type ReactNode, Suspense } from 'react';
import { SearchBox } from '@/components/search-box';
import { SignOutButton } from '@/components/auth-forms';
import { BackupBanner } from '@/components/backup-banner';
import { SystemBanner } from '@/components/system-banner';
import { NavLinks } from '@/components/nav';
import { Providers } from '@/components/providers';
import { requireOwner } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Every page in this group is owner-only (ADR-0006, D6.1). */
export default async function OwnerLayout({ children }: { children: ReactNode }) {
  await requireOwner();
  return (
    <Providers>
      <div className="app-shell">
        <header className="topbar">
          <Link href="/" className="brand">
            Photos
          </Link>
          <Suspense>
            <SearchBox />
          </Suspense>
          <nav>
            <NavLinks />
            <SignOutButton />
          </nav>
        </header>
        <SystemBanner />
        <BackupBanner />
        <div className="app-content">{children}</div>
      </div>
    </Providers>
  );
}
