import { redirect } from 'next/navigation';
import { JoinLibrary } from '@/components/join-library';
import { currentAccount } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * A library invite link (ADR-0013, D13.2). Signed out: sign up (the provider's page also
 * offers sign-in) and come back here; signed in: join, then open the library.
 */
export default async function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const back = `/join/${encodeURIComponent(code)}`;
  if (!(await currentAccount())) {
    redirect(`/api/auth/start?intent=signup&next=${encodeURIComponent(back)}`);
  }
  return (
    <main className="narrow">
      <h1>Joining a library</h1>
      <JoinLibrary code={decodeURIComponent(code)} />
    </main>
  );
}
