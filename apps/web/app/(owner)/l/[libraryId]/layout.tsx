import Link from 'next/link';
import { type ReactNode, Suspense } from 'react';
import { SearchBox } from '@/components/search-box';
import { SignOutButton } from '@/components/auth-forms';
import { BackupBanner } from '@/components/backup-banner';
import { SystemBanner } from '@/components/system-banner';
import { NavLinks } from '@/components/nav';
import { Providers } from '@/components/providers';
import { requireOwner } from '@/lib/auth';
import { libraryUrls } from '@/lib/library';

export const dynamic = 'force-dynamic';

/** Every page in this group is owner-only (ADR-0006, D6.1), inside one library (plan M1). */
export default async function OwnerLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ libraryId: string }>;
}) {
  const { libraryId } = await params;
  await requireOwner(libraryUrls(libraryId).href('/'));
  return (
    <Providers key={libraryId}>
      <div className="app-shell">
        <header className="topbar">
          <Link href={libraryUrls(libraryId).href('/')} className="brand">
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
        <SystemBanner libraryId={libraryId} />
        <BackupBanner libraryId={libraryId} />
        <div className="app-content">{children}</div>
      </div>
    </Providers>
  );
}
