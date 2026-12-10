import Link from 'next/link';
import { MembersAdmin } from '@/components/members-admin';
import { libraryUrls } from '@/lib/library';

/** Members and invites (ADR-0013); the API refuses anyone but an admin. */
export default async function MembersPage({ params }: { params: Promise<{ libraryId: string }> }) {
  const lib = libraryUrls((await params).libraryId);
  return (
    <main className="narrow">
      <p className="muted small">
        <Link href={lib.href('/settings')}>Settings</Link> /
      </p>
      <h1>Members</h1>
      <MembersAdmin />
    </main>
  );
}
