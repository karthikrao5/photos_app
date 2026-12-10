'use client';

import { useCan } from '@/lib/role';

import type { DateInput, EditRequest, Selection } from '@photos/shared';
import { errorMessage } from '@photos/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { api } from '@/lib/browser-api';
import { useEdit } from '@/lib/use-edit';
import { useToast } from '@/components/toasts';
import { AlbumPicker } from './album-picker';
import { DateEditor } from './date-editor';
import { LocationEditor, TimeZoneEditor } from './detail-panel';

type Panel = null | 'tag' | 'person' | 'album' | 'date' | 'shift' | 'timeZone' | 'location';

/**
 * Actions on a selection (D4.3). Each is one operation, reports how many items it affected,
 * and can be undone from the toast.
 */
function BulkBarInner({
  count,
  selection,
  inTrash = false,
  albumId,
  singleId,
  onClear,
}: {
  count: number;
  selection: Selection;
  inTrash?: boolean;
  /** In an album: offer "Remove from album" and "Set as cover". */
  albumId?: string;
  singleId?: string;
  onClear: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { edit, acceptSuggestion } = useEdit();
  const [panel, setPanel] = useState<Panel>(null);
  const run = async (req: EditRequest, clearAfter = false) => {
    const res = await edit(selection, req);
    if (res) {
      setPanel(null);
      if (clearAfter) onClear();
    }
    return res;
  };
  const btn = (label: string, onClick: () => void, extra?: string) => (
    <button type="button" className={`secondary ${extra ?? ''}`} onClick={onClick}>
      {label}
    </button>
  );
  const toggle = (p: Panel) => () => setPanel((cur) => (cur === p ? null : p));

  return (
    <div className="bulk-bar" data-testid="bulk-bar" onKeyDown={(e) => e.stopPropagation()}>
      {panel && (
        <div className="bulk-panel">
          {panel === 'tag' && (
            <NameAction
              kind="tags"
              onAdd={(n) => run({ addTags: [n] })}
              onRemove={(n) => run({ removeTags: [n] })}
              onAcceptSuggestion={async (n) => {
                if (await acceptSuggestion(selection, n)) setPanel(null);
              }}
            />
          )}
          {panel === 'person' && (
            <NameAction
              kind="people"
              onAdd={(n) => run({ addPeople: [n] })}
              onRemove={(n) => run({ removePeople: [n] })}
            />
          )}
          {panel === 'album' && (
            <AlbumPicker
              onCancel={() => setPanel(null)}
              onPick={(a) =>
                void run({ addToAlbum: a.id }).then(() =>
                  qc.invalidateQueries({ queryKey: ['albums'] }),
                )
              }
            />
          )}
          {panel === 'date' && (
            <DateEditor
              initialLocal={null}
              onCancel={() => setPanel(null)}
              onSave={(date: DateInput) => void run({ set: { date } })}
            />
          )}
          {panel === 'shift' && (
            <ShiftAction
              onCancel={() => setPanel(null)}
              onSave={(m) => void run({ shiftMinutes: m })}
            />
          )}
          {panel === 'timeZone' && (
            <TimeZoneEditor
              initial=""
              onCancel={() => setPanel(null)}
              onSave={(tz) => void run({ set: { timeZone: tz } })}
            />
          )}
          {panel === 'location' && (
            <LocationEditor
              initial={{ lat: null, lon: null, place: null }}
              onCancel={() => setPanel(null)}
              onSave={(l) => void run({ set: { location: l } })}
            />
          )}
        </div>
      )}
      <span className="bulk-count" data-testid="selection-count">
        {count.toLocaleString()} selected
      </span>
      <div className="bulk-actions">
        {inTrash ? (
          btn('Restore', () => void run({ trash: false }, true))
        ) : (
          <>
            <Group>
              {btn('Tag', toggle('tag'))}
              {btn('Person', toggle('person'))}
              {btn('Add to album', toggle('album'))}
              {albumId &&
                btn('Remove from album', () => void run({ removeFromAlbum: albumId }, true))}
              {albumId &&
                singleId &&
                btn('Set as cover', async () => {
                  const { error } = await api.PATCH('/api/albums/{id}', {
                    params: { path: { id: albumId } },
                    body: { coverItemId: singleId },
                  });
                  toast(
                    error
                      ? { message: errorMessage(error), tone: 'error' }
                      : { message: 'Cover set' },
                  );
                  void qc.invalidateQueries({ queryKey: ['albums'] });
                  void qc.invalidateQueries({ queryKey: ['album', albumId] });
                })}
            </Group>
            <Group>
              {btn('★ Favorite', () => void run({ set: { favorite: true } }))}
              {btn('Unfavorite', () => void run({ set: { favorite: false } }))}
              {btn('Reject', () => void run({ set: { rejected: true } }, true))}
              {btn('Unreject', () => void run({ set: { rejected: false } }))}
            </Group>
            <Group>
              {btn('Date', toggle('date'))}
              {btn('Shift time', toggle('shift'))}
              {btn('Time zone', toggle('timeZone'))}
              {btn('Location', toggle('location'))}
            </Group>
            <Group>
              {btn('Mark reviewed', () => void run({ markReviewed: true }))}
              {btn('Move to Trash', () => void run({ trash: true }, true), 'danger')}
            </Group>
          </>
        )}
      </div>
      <button type="button" className="link" onClick={onClear} aria-label="Clear selection">
        Clear
      </button>
    </div>
  );
}

const Group = ({ children }: { children: ReactNode }) => (
  <span className="bulk-group">{children}</span>
);

function NameAction({
  kind,
  onAdd,
  onRemove,
  onAcceptSuggestion,
}: {
  kind: 'tags' | 'people';
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
  /** Tags only: add the tag to just the selected photos that have it as a suggestion. */
  onAcceptSuggestion?: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const suggestions = useQuery({
    queryKey: ['suggest', kind, name.trim()],
    queryFn: async () => {
      const { data } = await api.GET(kind === 'tags' ? '/api/tags' : '/api/people', {
        params: { query: { prefix: name.trim(), limit: 8 } },
      });
      return data?.items ?? [];
    },
  });
  const listId = `bulk-${kind}`;
  const n = name.trim();
  return (
    <form
      className="row tight"
      onSubmit={(e) => {
        e.preventDefault();
        if (n) onAdd(n);
      }}
    >
      <input
        autoFocus
        list={listId}
        aria-label={kind === 'tags' ? 'Tag' : 'Person'}
        placeholder={kind === 'tags' ? 'Tag' : 'Person'}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <datalist id={listId}>
        {suggestions.data?.map((s) => (
          <option key={s.id} value={s.name} label={s.suggested ? 'suggested' : undefined} />
        ))}
      </datalist>
      <button type="submit" disabled={!n}>
        Add
      </button>
      {onAcceptSuggestion && (
        <button
          type="button"
          className="secondary"
          disabled={!n}
          title="Tag only the selected photos that have this suggestion"
          onClick={() => onAcceptSuggestion(n)}
        >
          Accept suggestion
        </button>
      )}
      <button type="button" className="secondary" disabled={!n} onClick={() => onRemove(n)}>
        Remove
      </button>
    </form>
  );
}

function ShiftAction({
  onSave,
  onCancel,
}: {
  onSave: (minutes: number) => void;
  onCancel: () => void;
}) {
  const [sign, setSign] = useState<1 | -1>(1);
  const [h, setH] = useState(0);
  const [m, setM] = useState(0);
  const total = sign * (h * 60 + m);
  return (
    <form
      className="row tight"
      onSubmit={(e) => {
        e.preventDefault();
        if (total !== 0) onSave(total);
      }}
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
    >
      <select
        aria-label="Direction"
        value={sign}
        onChange={(e) => setSign(Number(e.target.value) as 1 | -1)}
      >
        <option value={1}>Later by</option>
        <option value={-1}>Earlier by</option>
      </select>
      <input
        aria-label="Hours"
        type="number"
        min={0}
        value={h}
        onChange={(e) => setH(Math.max(0, Number(e.target.value)))}
      />
      h
      <input
        aria-label="Minutes"
        type="number"
        min={0}
        max={59}
        value={m}
        onChange={(e) => setM(Math.max(0, Number(e.target.value)))}
      />
      min
      <button type="submit" disabled={total === 0}>
        Shift
      </button>
      <span className="small muted">Keeps the spacing between photos.</span>
    </form>
  );
}

/** Only for editors and up (ADR-0013, D13.1): other roles don't see it. */
export function BulkBar(props: React.ComponentProps<typeof BulkBarInner>) {
  return useCan('editor') ? <BulkBarInner {...props} /> : null;
}
