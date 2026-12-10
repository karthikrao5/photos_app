'use client';

import { errorMessage } from '@photos/api-client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AlbumIcon } from '@/components/icons';
import { useAlbums } from '@/components/photos/album-picker';
import { api } from '@/lib/browser-api';
import { useCan } from '@/lib/role';
import { useLibrary } from '@/lib/use-library';

/** Albums (D5.1): flat, made and ordered by the library's editors and admins. */
export default function AlbumsPage() {
  const albums = useAlbums();
  const router = useRouter();
  const lib = useLibrary();
  const editor = useCan('editor');
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <main className="wide">
      <div className="page-head">
        <h1>
          <AlbumIcon size={22} /> Albums
        </h1>
        {editor && (
          <form
            className="row tight"
            onSubmit={async (e) => {
              e.preventDefault();
              const { data, error } = await api.POST('/api/albums', {
                body: { title: title.trim() },
              });
              if (error || !data) return setError(errorMessage(error));
              void qc.invalidateQueries({ queryKey: ['albums'] });
              router.push(lib.href(`/albums/${data.id}`));
            }}
          >
            <input
              aria-label="New album title"
              placeholder="New album"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <button type="submit" disabled={!title.trim()}>
              Create
            </button>
            {error && <span className="form-error">{error}</span>}
          </form>
        )}
      </div>
      {albums.data?.length === 0 && (
        <p className="muted">
          {editor
            ? 'No albums yet. Create one here, or select photos in any view and choose “Add to album”.'
            : 'No albums yet.'}
        </p>
      )}
      <ul className="album-cards">
        {albums.data?.map((a) => (
          <li key={a.id}>
            <Link
              href={lib.href(`/albums/${a.id}`)}
              className="album-card"
              data-testid="album-card"
            >
              <span className="album-cover">
                {a.coverHash ? (
                  <img src={lib.thumb(a.coverHash)} alt="" loading="lazy" />
                ) : (
                  <AlbumIcon size={40} />
                )}
              </span>
              <span className="album-title">{a.title}</span>
              <span className="muted small">
                {a.count.toLocaleString()} photo{a.count === 1 ? '' : 's'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
