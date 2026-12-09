import { ShareAlbum } from '@/components/share/share-album';

export default async function SharedAlbumPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ShareAlbum id={id} />;
}
