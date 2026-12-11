'use client';

import type { CountsResponse } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { api } from '@/lib/browser-api';
import { useCan } from '@/lib/role';
import { useLibrary } from '@/lib/use-library';
import {
  AlbumIcon,
  FolderIcon,
  InboxIcon,
  MissingIcon,
  PhotosIcon,
  SettingsIcon,
  TrashIcon,
  UploadIcon,
  PeopleIcon,
} from './icons';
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

/**
 * The library's navigation, in the sidebar: an icon and a label per page, the label hidden when
 * the sidebar is collapsed. The Inbox always shows its count (D4.1).
 */
export function NavLinks() {
  const counts = useCounts();
  const path = usePathname();
  const lib = useLibrary();
  // Curation pages are for editors and admins (ADR-0013, D13.1).
  const editor = useCan('editor');
  const link = (to: string, label: string, icon: ReactNode, n?: number) => {
    const href = lib.href(to);
    const active = path === href || (to !== '/' && path.startsWith(href + '/'));
    const count = n !== undefined && n > 0 ? n.toLocaleString() : null;
    return (
      <Link
        href={href}
        className={active ? 'active' : ''}
        aria-current={active ? 'page' : undefined}
        title={count ? `${label} (${count})` : label}
        data-testid={`nav-${label.toLowerCase()}`}
      >
        <span className="nav-icon">{icon}</span>
        <span className="nav-label">{label}</span>
        {count && <span className="nav-count">{count}</span>}
      </Link>
    );
  };
  return (
    <>
      {link('/', 'Photos', <PhotosIcon />)}
      {editor && link('/inbox', 'Inbox', <InboxIcon />, counts?.inbox ?? 0)}
      {link('/albums', 'Albums', <AlbumIcon size={18} />)}
      {link('/people', 'People', <PeopleIcon />)}
      {link('/folders', 'Folders', <FolderIcon size={18} />)}
      {editor && link('/upload', 'Upload', <UploadIcon />)}
      {editor && link('/trash', 'Trash', <TrashIcon />, counts?.trash)}
      {editor && !!counts?.missing && link('/missing', 'Missing', <MissingIcon />, counts.missing)}
      {link('/settings', 'Settings', <SettingsIcon />)}
    </>
  );
}
