import { redirect } from 'next/navigation';
import { homeLibrary, requireAccount } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * A page path without a library (/inbox, an old bookmark) opens the same page in the library
 * `/` would open.
 */
export default async function WithoutLibrary({
  params,
  searchParams,
}: {
  params: Promise<{ rest: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { rest } = await params;
  const path = `/${rest.map(encodeURIComponent).join('/')}`;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) query.append(k, x);
  }
  const qs = query.size ? `?${query}` : '';
  const home = homeLibrary(await requireAccount(path + qs));
  redirect(home ? `/l/${home}${path}${qs}` : '/welcome');
}
