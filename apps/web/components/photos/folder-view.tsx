'use client';

import type { FolderResponse } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FolderIcon } from '@/components/icons';
import { api } from '@/lib/browser-api';
import { FlatGrid } from './flat-grid';
import { useLibrary } from '@/lib/use-library';

/**
 * The read-only Folders view (D5.2, D12.1): each source ("Uploads", the library's indexed folder)
 * at the top, real folder names below, no editing.
 */
export function FolderView() {
  const lib = useLibrary();
  const id = useSearchParams().get('id') ?? undefined;
  const q = useQuery({
    queryKey: ['folder', id ?? 'root'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/folders', { params: { query: { id } } });
      return { data: data ?? null, missing: !!error };
    },
  });
  const f: FolderResponse | null = q.data?.data ?? null;
  if (q.isPending) return <div className="page-message muted">Loading…</div>;
  if (!f)
    return (
      <div className="page-message">
        No folders yet. Upload photos, or scan this library’s folder from Settings.
      </div>
    );

  const top = f.folder.id === '';
  const href = (fid: string) => lib.href(fid === '' ? '/folders' : `/folders?id=${fid}`);
  const header = (
    <div className="album-head">
      <span className="kind-label" data-testid="kind-label">
        <FolderIcon /> <span>Folder</span>{' '}
        <span className="small">· read-only, mirrors your drive</span>
      </span>
      <nav className="breadcrumbs" aria-label="Folder path">
        {f.ancestors.map((a) => (
          <span key={a.id || 'top'}>
            <Link href={href(a.id)}>{a.name}</Link>
            <span className="muted"> / </span>
          </span>
        ))}
        <h1>{f.folder.name}</h1>
      </nav>
    </div>
  );

  const children = f.children.length > 0 && (
    <ul className="folder-list" data-testid="folder-list">
      {f.children.map((c) => (
        <li key={c.id}>
          <Link href={lib.href(`/folders?id=${c.id}`)} className="folder-link">
            <FolderIcon size={20} />
            <span>{c.name}</span>
            <span className="muted small">
              {c.itemCount > 0 &&
                `${c.itemCount.toLocaleString()} photo${c.itemCount === 1 ? '' : 's'}`}
              {c.itemCount > 0 && c.folderCount > 0 && ' · '}
              {c.folderCount > 0 && `${c.folderCount} folder${c.folderCount === 1 ? '' : 's'}`}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );

  if (top) {
    return (
      <div className="timeline-page">
        <div className="toolbar">{header}</div>
        {children}
      </div>
    );
  }

  return (
    <FlatGrid
      key={f.folder.id}
      query={{ view: 'folder', folderId: f.folder.id }}
      title={header}
      above={children}
      empty={f.children.length ? '' : 'No photos in this folder.'}
      actions={({ total }) =>
        total > 0 && (
          <Link href={lib.href(`/triage?set=folder:${f.folder.id}`)} className="button secondary">
            Triage
          </Link>
        )
      }
    />
  );
}
