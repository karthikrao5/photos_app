'use client';

import { errorMessage } from '@photos/api-client';
import type { AlbumSummary } from '@photos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AlbumIcon } from '@/components/icons';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { AlbumOrder } from './album-order';
import { FlatGrid } from './flat-grid';
import { useCan } from '@/lib/role';
import { useLibrary } from '@/lib/use-library';

/** One album (D5.1): title, description, members in custom order; reorder mode uses drag and drop. */
export function AlbumView({ id }: { id: string }) {
  const lib = useLibrary();
  const editor = useCan('editor');
  const qc = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [reorder, setReorder] = useState(false);
  const [saving, setSaving] = useState(0);
  const album = useQuery({
    queryKey: ['album', id],
    queryFn: async (): Promise<AlbumSummary | null> =>
      (await api.GET('/api/albums/{id}', { params: { path: { id } } })).data ?? null,
  });
  const a = album.data;
  if (album.isPending) return <div className="page-message muted">Loading…</div>;
  if (!a)
    return (
      <div className="page-message">
        No such album. <Link href={lib.href('/albums')}>All albums</Link>
      </div>
    );

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['album', id] });
    void qc.invalidateQueries({ queryKey: ['albums'] });
  };

  const header = (
    <div className="album-head">
      <span className="kind-label" data-testid="kind-label">
        <AlbumIcon /> <span>Album</span>
      </span>
      {editing ? (
        <AlbumForm
          album={a}
          onDone={() => {
            setEditing(false);
            refresh();
          }}
        />
      ) : (
        <>
          <h1 data-testid="album-title">{a.title}</h1>
          {a.description && <p className="muted album-description">{a.description}</p>}
        </>
      )}
    </div>
  );

  const actions = ({ total }: { total: number }) => (
    <>
      {editor && total > 0 && !reorder && (
        <Link href={lib.href(`/triage?set=album:${id}`)} className="button secondary">
          Triage
        </Link>
      )}
      {editor && total > 1 && (
        <button
          type="button"
          className="secondary"
          disabled={saving > 0}
          onClick={() => setReorder((r) => !r)}
          data-testid="reorder"
        >
          {reorder ? (saving > 0 ? 'Saving…' : 'Done') : 'Reorder'}
        </button>
      )}
      {editor && !reorder && (
        <>
          <button type="button" className="secondary" onClick={() => setEditing((e) => !e)}>
            Edit
          </button>
          <button
            type="button"
            className="secondary danger"
            onClick={async () => {
              if (!confirm(`Delete the album “${a.title}”? Its photos stay in your library.`))
                return;
              const { error } = await api.DELETE('/api/albums/{id}', { params: { path: { id } } });
              if (error) return toast({ message: errorMessage(error), tone: 'error' });
              void qc.invalidateQueries({ queryKey: ['albums'] });
              toast({ message: `Deleted album “${a.title}”` });
              router.push(lib.href('/albums'));
            }}
          >
            Delete
          </button>
        </>
      )}
    </>
  );

  if (reorder)
    return (
      <AlbumOrder
        albumId={id}
        header={header}
        actions={actions({ total: a.count + 2 })}
        onSaving={setSaving}
      />
    );

  return (
    <FlatGrid
      query={{ view: 'album', albumId: id }}
      title={header}
      empty="This album is empty. Select photos anywhere and choose “Add to album”."
      actions={actions}
    />
  );
}

function AlbumForm({ album, onDone }: { album: AlbumSummary; onDone: () => void }) {
  const [title, setTitle] = useState(album.title);
  const [description, setDescription] = useState(album.description ?? '');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="stack tight album-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const { error } = await api.PATCH('/api/albums/{id}', {
          params: { path: { id: album.id } },
          body: { title, description: description || null },
        });
        if (error) return setError(errorMessage(error));
        onDone();
      }}
    >
      <input
        aria-label="Album title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        autoFocus
      />
      <textarea
        aria-label="Description"
        placeholder="Description (optional)"
        rows={2}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="row tight">
        <button type="submit" disabled={!title.trim()}>
          Save
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
        {error && <span className="form-error">{error}</span>}
      </div>
    </form>
  );
}
