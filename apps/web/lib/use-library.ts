'use client';

import { useParams } from 'next/navigation';
import { useMemo } from 'react';
import { libraryUrls } from './library';

/** The library being viewed (from the /l/[libraryId] route) and URLs inside it. */
export function useLibrary() {
  const { libraryId } = useParams<{ libraryId?: string }>();
  if (!libraryId) throw new Error('useLibrary() used outside a library page');
  return useMemo(() => libraryUrls(libraryId), [libraryId]);
}
