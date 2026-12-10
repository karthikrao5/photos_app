import { redirect } from 'next/navigation';
import { homeLibrary, requireAccount } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Opens the library used last, else the first; no library yet means /welcome. */
export default async function Home() {
  const home = homeLibrary(await requireAccount());
  redirect(home ? `/l/${home}` : '/welcome');
}
