import { Suspense } from 'react';
import { Triage } from '@/components/photos/triage';

export default function TriagePage() {
  return (
    <Suspense>
      <Triage />
    </Suspense>
  );
}
