'use client';

import type { EditRequest, GridItem, ItemDetail } from '@photos/shared';
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useCounts } from '@/components/nav';
import { useShowRejected } from '@/components/prefs';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/browser-api';
import { formatDay } from '@/lib/dates';
import { actionFor, TRIAGE_SHORTCUTS } from '@/lib/shortcuts';
import { useEdit } from '@/lib/use-edit';
import { type FlatQuery, useFlatList } from '@/lib/use-flat-list';
import { AlbumPicker } from './album-picker';
import { useLibrary } from '@/lib/use-library';

type Local = Partial<Pick<GridItem, 'favorite' | 'rejected' | 'inbox'>>;
type Prompt = null | { kind: 'tag' | 'person' | 'caption' | 'album'; value: string };

const UUID = /^[0-9a-f-]{36}$/i;

/** `set=inbox` (default), `set=album:<id>`, `set=folder:<id>` or `set=search:<query>`. */
function parseSet(set: string): FlatQuery | null {
  if (set === 'inbox') return { view: 'inbox' };
  if (set.startsWith('search:')) return { view: 'search', q: set.slice('search:'.length) };
  const [kind, id] = set.split(':');
  if (kind === 'album' && id && UUID.test(id)) return { view: 'album', albumId: id };
  if (kind === 'folder' && id && UUID.test(id)) return { view: 'folder', folderId: id };
  return null;
}

function backHref(q: FlatQuery | null): string {
  if (q?.view === 'album') return `/albums/${q.albumId}`;
  if (q?.view === 'folder') return `/folders?id=${q.folderId}`;
  if (q?.view === 'search') return `/search?q=${encodeURIComponent(q.q)}`;
  return '/inbox';
}

const AHEAD = 5;
const BEHIND = 2;

/**
 * Full-screen keyboard triage (D4.2): one photo at a time, by default the Inbox in capture
 * order. The list stays as it was when triage started, so reviewed photos don't vanish and
 * positions don't shift. Edits show immediately and are saved in the background.
 */
export function Triage() {
  const lib = useLibrary();
  const router = useRouter();
  const params = useSearchParams();
  const set = params.get('set') ?? 'inbox';
  const { showRejected } = useShowRejected();
  const query = parseSet(set);
  const list = useFlatList(query ?? { view: 'inbox' }, showRejected);
  const total = list.total ?? 0;
  const counts = useCounts();
  const { edit, undo } = useEdit();
  const toast = useToast();
  const [pos, setPos] = useState(0);
  const [local, setLocal] = useState<Map<string, Local>>(() => new Map());
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [help, setHelp] = useState(false);
  const history = useRef<string[]>([]);
  const decoded = useRef(new Map<string, HTMLImageElement>());

  const base = list.itemAt(pos);
  const item = base ? { ...base, ...local.get(base.id) } : undefined;
  const done = list.total !== null && pos >= total;

  const detail = useQuery({
    queryKey: ['item', base?.id],
    enabled: !!base,
    queryFn: async (): Promise<ItemDetail | null> => {
      const { data } = await api.GET('/api/items/{id}', { params: { path: { id: base!.id } } });
      return data ?? null;
    },
  });

  // Keep the next few and previous couple of previews decoded, so stepping is instant.
  useEffect(() => {
    const keep = new Set<string>();
    for (let d = -BEHIND; d <= AHEAD; d++) {
      list.ensurePosition(pos + d);
      const it = list.itemAt(pos + d);
      if (!it?.hash) continue;
      keep.add(it.hash);
      if (!decoded.current.has(it.hash)) {
        const img = new Image();
        img.src = lib.preview(it.hash);
        void img.decode().catch(() => {});
        decoded.current.set(it.hash, img);
      }
    }
    for (const h of decoded.current.keys()) if (!keep.has(h)) decoded.current.delete(h);
  }, [pos, list]);

  const save = useCallback(
    async (id: string, req: EditRequest, optimistic: Local) => {
      const before = local.get(id);
      setLocal((m) => new Map(m).set(id, { ...m.get(id), ...optimistic }));
      const res = await edit([id], req, { quiet: true });
      if (!res) setLocal((m) => new Map(m).set(id, before ?? {}));
      else if (res.operation) history.current.push(res.operation.id);
    },
    [edit, local],
  );

  const step = useCallback(
    (d: number) => setPos((p) => Math.max(0, Math.min(total, p + d))),
    [total],
  );

  const act = useCallback(
    (action: ReturnType<typeof actionFor>) => {
      if (!action) return false;
      if (action === 'exit') {
        router.push(lib.href(backHref(query)));
        return true;
      }
      if (action === 'help') {
        setHelp((h) => !h);
        return true;
      }
      if (action === 'prev') return (step(-1), true);
      if (action === 'next') return (step(1), true);
      if (action === 'undo') {
        const op = history.current.pop();
        if (op) {
          void undo(op).then(() => setLocal(new Map()));
        } else toast({ message: 'Nothing to undo' });
        return true;
      }
      if (!item) return false;
      switch (action) {
        case 'favorite':
          void save(
            item.id,
            { set: { favorite: !item.favorite } },
            { favorite: !item.favorite, inbox: false },
          );
          return true;
        case 'reject':
          void save(
            item.id,
            { set: { rejected: !item.rejected } },
            { rejected: !item.rejected, inbox: false },
          );
          return true;
        case 'reviewed':
          if (item.inbox) void save(item.id, { markReviewed: true }, { inbox: false });
          step(1);
          return true;
        case 'tag':
          setPrompt({ kind: 'tag', value: '' });
          return true;
        case 'person':
          setPrompt({ kind: 'person', value: '' });
          return true;
        case 'caption':
          setPrompt({ kind: 'caption', value: detail.data?.curated.caption ?? '' });
          return true;
        case 'album':
          setPrompt({ kind: 'album', value: '' });
          return true;
      }
      return false;
    },
    [item, router, set, step, undo, toast, save, detail.data],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (prompt || list.total === null) return;
      if (act(actionFor(e))) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [act, prompt, list.total]);

  const submitPrompt = () => {
    if (!prompt || !item) return;
    const v = prompt.value.trim();
    if (prompt.kind === 'caption')
      void save(item.id, { set: { caption: v || null } }, { inbox: false });
    else if (v)
      void save(item.id, prompt.kind === 'tag' ? { addTags: [v] } : { addPeople: [v] }, {
        inbox: false,
      });
    setPrompt(null);
  };

  if (!query) return <p className="page-message">Unknown triage set.</p>;

  return (
    <div className="triage" data-testid="triage" data-position={pos}>
      <div className="triage-stage">
        {done ? (
          <div className="triage-done">
            <h2>That&apos;s everything</h2>
            <p className="muted">
              {query.view !== 'inbox'
                ? `You reached the end of ${query.view === 'search' ? 'the results' : `this ${query.view}`}.`
                : counts?.inbox
                  ? `${counts.inbox.toLocaleString()} still in the Inbox.`
                  : 'The Inbox is empty.'}
            </p>
            <button type="button" onClick={() => router.push(lib.href(backHref(query)))}>
              {query.view === 'inbox' ? 'Back to the Inbox' : 'Back'}
            </button>
          </div>
        ) : item?.hash ? (
          <img
            key={item.hash}
            className="viewer-img"
            src={lib.preview(item.hash)}
            alt=""
            onError={(e) => ((e.target as HTMLImageElement).src = lib.thumb(item.hash!))}
          />
        ) : (
          <div className="viewer-loading" />
        )}
        {prompt?.kind === 'album' && item && (
          <div className="triage-prompt">
            <AlbumPicker
              onCancel={() => setPrompt(null)}
              onPick={(a) => {
                setPrompt(null);
                void save(item.id, { addToAlbum: a.id }, { inbox: false }).then(() =>
                  toast({ message: `Added to “${a.title}”` }),
                );
              }}
            />
          </div>
        )}
        {prompt && prompt.kind !== 'album' && (
          <form
            className="triage-prompt"
            onSubmit={(e) => {
              e.preventDefault();
              submitPrompt();
            }}
          >
            <label>
              {prompt.kind === 'tag'
                ? 'Add tag'
                : prompt.kind === 'person'
                  ? 'Add person'
                  : 'Caption'}
              <input
                autoFocus
                value={prompt.value}
                onChange={(e) => setPrompt({ ...prompt, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setPrompt(null);
                  }
                }}
              />
            </label>
          </form>
        )}
        {help && (
          <div className="triage-help" role="dialog" aria-label="Shortcuts">
            <dl>
              {TRIAGE_SHORTCUTS.map((s) => (
                <div key={s.id}>
                  <dt>
                    <kbd>{s.display}</kbd>
                  </dt>
                  <dd>{s.label}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
      <div className="viewer-bar">
        <span className="small">
          {item ? (item.label ?? (item.localDate ? formatDay(item.localDate) : 'Undated')) : ''}
          <span className="muted">
            {' '}
            · {Math.min(pos + 1, total).toLocaleString()} of {total.toLocaleString()} · Inbox{' '}
            <span data-testid="triage-inbox-count">{counts?.inbox ?? '…'}</span>
          </span>
        </span>
        <span className="row tight triage-state">
          {item?.favorite && <span className="pill fav">★ Favorite</span>}
          {item?.rejected && <span className="pill reject">Rejected</span>}
          {item && !item.inbox && <span className="pill">Reviewed</span>}
          <span className="small muted">Space: reviewed · F · X · T · P · C · U · ? for all</span>
        </span>
      </div>
    </div>
  );
}
