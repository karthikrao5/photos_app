import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { requireOwner } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * A page path without a library (/inbox, an old bookmark) opens the same page in the first
 * library you can use.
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
  await requireOwner(path + qs);
  const { data } = await (await serverApi()).GET('/api/libraries', { cache: 'no-store' });
  const first = data?.libraries[0];
  if (!first) throw new Error('No library is available yet.');
  redirect(`/l/${first.id}${path}${qs}`);
}
