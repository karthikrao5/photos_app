import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';
import { AccountMenu } from '@/components/account-menu';
import { NavLinks } from '@/components/nav';
import { ShowRejectedToggle } from '@/components/prefs';
import { Providers } from '@/components/providers';
import { SearchBox } from '@/components/search-box';
import { Sidebar } from '@/components/sidebar';
import { SystemBanner } from '@/components/system-banner';
import { serverApi } from '@/lib/api';
import { requireAccount } from '@/lib/auth';
import { libraryUrls } from '@/lib/library';
import { NAV_COOKIE } from '@/lib/nav-state';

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
  const navCollapsed = (await cookies()).get(NAV_COOKIE)?.value === 'closed';
  return (
    <Providers key={libraryId} role={library.role}>
      <div className="app-shell">
        <Sidebar
          initial={navCollapsed ? 'closed' : 'open'}
          brandHref={lib.href('/')}
          libraryName={library.name}
          nav={<NavLinks />}
          footer={
            <>
              <ShowRejectedToggle />
              <AccountMenu me={me} libraryId={libraryId} inSidebar />
            </>
          }
        />
        <div className="app-main">
          <header className="topbar">
            <Suspense>
              <SearchBox />
            </Suspense>
          </header>
          <SystemBanner libraryId={libraryId} />
          <div className="app-content">{children}</div>
        </div>
      </div>
    </Providers>
  );
}
