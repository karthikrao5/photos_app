'use client';

import { errorMessage } from '@photos/api-client';
import type { AlbumSummary } from '@photos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/browser-api';

export function useAlbums() {
  return useQuery({
    queryKey: ['albums'],
    queryFn: async (): Promise<AlbumSummary[]> => (await api.GET('/api/albums')).data?.albums ?? [],
  });
}

/** Choose an album by name, or create one (bulk "Add to album", triage A). */
export function AlbumPicker({
  onPick,
  onCancel,
}: {
  onPick: (album: AlbumSummary) => void;
  onCancel: () => void;
}) {
  const albums = useAlbums();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const t = text.trim().toLowerCase();
  const matches = (albums.data ?? []).filter((a) => a.title.toLowerCase().includes(t)).slice(0, 8);
  const exact = (albums.data ?? []).find((a) => a.title.toLowerCase() === t);

  const create = async () => {
    const { data, error } = await api.POST('/api/albums', { body: { title: text.trim() } });
    if (error || !data) return setError(errorMessage(error));
    void qc.invalidateQueries({ queryKey: ['albums'] });
    onPick(data);
  };

  return (
    <form
      className="album-picker stack tight"
      data-testid="album-picker"
      onSubmit={(e) => {
        e.preventDefault();
        if (exact) onPick(exact);
        else if (matches.length === 1 && t) onPick(matches[0]!);
        else if (t) void create();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onCancel();
      }}
    >
      <input
        autoFocus
        aria-label="Album"
        placeholder="Album name"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <ul className="picker-list">
        {matches.map((a) => (
          <li key={a.id}>
            <button type="button" className="link" onClick={() => onPick(a)}>
              {a.title} <span className="muted small">{a.count}</span>
            </button>
          </li>
        ))}
        {t && !exact && (
          <li>
            <button type="button" className="link" onClick={() => void create()}>
              Create album “{text.trim()}”
            </button>
          </li>
        )}
      </ul>
      {error && <span className="form-error">{error}</span>}
    </form>
  );
}
