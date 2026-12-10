import Link from 'next/link';
import { notFound } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';
import { AccountMenu } from '@/components/account-menu';
import { NavLinks } from '@/components/nav';
import { Providers } from '@/components/providers';
import { SearchBox } from '@/components/search-box';
import { SystemBanner } from '@/components/system-banner';
import { serverApi } from '@/lib/api';
import { requireAccount } from '@/lib/auth';
import { libraryUrls } from '@/lib/library';

export const dynamic = 'force-dynamic';

/**
 * Every page in one library (plan M1), for its members only (ADR-0010, D10.2). A library the
 * account doesn't belong to is not found, like one that doesn't exist.
 */
export default async function LibraryLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ libraryId: string }>;
}) {
  const { libraryId } = await params;
  const lib = libraryUrls(libraryId);
  const me = await requireAccount(lib.href('/'));
  const { data: library } = await (
    await serverApi(libraryId)
  ).GET('/api/libraries/{libraryId}', {
    params: { path: { libraryId } },
    cache: 'no-store',
  });
  if (!library) notFound();
  return (
    <Providers key={libraryId} role={library.role}>
      <div className="app-shell">
        <header className="topbar">
          <Link href={lib.href('/')} className="brand" title={library.name}>
            Photos
          </Link>
          <Suspense>
            <SearchBox />
          </Suspense>
          <nav>
            <NavLinks />
            <AccountMenu me={me} libraryId={libraryId} />
          </nav>
        </header>
        <SystemBanner libraryId={libraryId} />
        <div className="app-content">{children}</div>
      </div>
    </Providers>
  );
}
