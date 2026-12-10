import Link from 'next/link';
import { SharingSettings } from '@/components/sharing-settings';
import { libraryUrls } from '@/lib/library';

export default async function SharingPage({ params }: { params: Promise<{ libraryId: string }> }) {
  const lib = libraryUrls((await params).libraryId);
  return (
    <main className="narrow">
      <p className="muted small">
        <Link href={lib.href('/settings')}>Settings</Link> /
      </p>
      <h1>Sharing</h1>
      <SharingSettings />
    </main>
  );
}
