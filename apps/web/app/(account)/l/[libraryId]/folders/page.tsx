'use client';

import { Suspense } from 'react';
import { FolderView } from '@/components/photos/folder-view';

export default function FoldersPage() {
  return (
    <Suspense>
      <FolderView />
    </Suspense>
  );
}
