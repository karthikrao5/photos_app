import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

/**
 * Share pages (ADR-0009 D9.3–D9.5): no library navigation, no account sign-in. While sharing is off
 * the public share API doesn't exist, and these pages 404 too.
 */
export default async function ShareLayout({ children }: { children: ReactNode }) {
  const api = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';
  const res = await fetch(`${api}/api/public/s/status`, { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) notFound();
  return <div className="share-shell">{children}</div>;
}
