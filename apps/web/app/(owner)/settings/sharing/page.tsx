import Link from 'next/link';
import { SharingSettings } from '@/components/sharing-settings';

export default function SharingPage() {
  return (
    <main className="narrow">
      <p className="muted small">
        <Link href="/settings">Settings</Link> /
      </p>
      <h1>Sharing</h1>
      <SharingSettings />
    </main>
  );
}
