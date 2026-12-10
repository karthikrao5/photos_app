'use client';

import { use } from 'react';
import { AlbumView } from '@/components/photos/album-view';

export default function AlbumPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <AlbumView id={id} />;
}
