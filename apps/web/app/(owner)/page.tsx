import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { requireOwner } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Opens the first library you can use. */
export default async function Home() {
  await requireOwner();
  const { data } = await (await serverApi()).GET('/api/libraries', { cache: 'no-store' });
  const first = data?.libraries[0];
  if (!first) throw new Error('No library is available yet.');
  redirect(`/l/${first.id}`);
}
