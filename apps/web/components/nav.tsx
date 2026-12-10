'use client';

import type { CountsResponse } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { api } from '@/lib/browser-api';
import { useCan } from '@/lib/role';
import { useLibrary } from '@/lib/use-library';
import { ShowRejectedToggle } from './prefs';
import { useLibraryVersion } from './toasts';

export function useCounts() {
  const { version } = useLibraryVersion();
  const q = useQuery({
    queryKey: ['counts'],
    refetchInterval: 60_000,
    queryFn: async (): Promise<CountsResponse> => {
      const { data } = await api.GET('/api/counts');
      return data ?? { inbox: 0, trash: 0, rejected: 0, missing: 0 };
    },
  });
  const { refetch } = q;
  useEffect(() => {
    if (version > 0) void refetch();
  }, [version, refetch]);
  return q.data;
}

/** Top navigation; the Inbox always shows its count (D4.1). */
export function NavLinks() {
  const counts = useCounts();
  const path = usePathname();
  const lib = useLibrary();
  // Curation pages are for editors and admins (ADR-0013, D13.1).
  const editor = useCan('editor');
  const link = (to: string, label: string, n?: number) => {
    const href = lib.href(to);
    return (
      <Link
        href={href}
        className={path === href || (to !== '/' && path.startsWith(href + '/')) ? 'active' : ''}
        data-testid={`nav-${label.toLowerCase()}`}
      >
        {label}
        {n !== undefined && n > 0 && <span className="nav-count">{n.toLocaleString()}</span>}
      </Link>
    );
  };
  return (
    <>
      {link('/', 'Photos')}
      {editor && link('/inbox', 'Inbox', counts?.inbox ?? 0)}
      {link('/albums', 'Albums')}
      {link('/folders', 'Folders')}
      {editor && link('/trash', 'Trash', counts?.trash)}
      {editor && !!counts?.missing && link('/missing', 'Missing', counts.missing)}
      {link('/settings', 'Settings')}
      <ShowRejectedToggle />
    </>
  );
}
