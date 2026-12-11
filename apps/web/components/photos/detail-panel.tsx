'use client';

import type { DateInput, ItemDetail, ItemHistoryResponse } from '@photos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
import { useLibrary } from '@/lib/use-library';
import { api } from '@/lib/browser-api';
import { formatDay } from '@/lib/dates';
import { formatBytes, formatDateTime } from '@/lib/format';
import { useEdit } from '@/lib/use-edit';
import { useCanEdit } from '@/lib/use-media';
import { ChipInput } from './chip-input';
import { DateEditor } from './date-editor';
import { Suggestions } from './suggestions';

const TIME_ZONES: string[] =
  typeof Intl !== 'undefined' && 'supportedValuesOf' in Intl
    ? Intl.supportedValuesOf('timeZone')
    : [];

function offsetLabel(min: number | null | undefined): string | null {
  if (min === null || min === undefined) return null;
  const sign = min >= 0 ? '+' : '−';
  const a = Math.abs(min);
  return `UTC${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** How the effective date reads: the label for approximate dates, else the local date and time. */
export function describeDate(d: ItemDetail): string {
  const c = d.curated.date;
  if (c)
    return (
      c.label ?? (c.precision === 'exact' ? c.local.slice(0, 16) : formatDay(c.local.slice(0, 10)))
    );
  if (d.extracted?.takenLocal) return d.extracted.takenLocal.slice(0, 16);
  return 'Undated';
}

function Field({
  label,
  overridden,
  fromFile,
  onRevert,
  children,
}: {
  label: string;
  overridden?: boolean;
  fromFile?: string;
  onRevert?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="field" data-field={label.toLowerCase()}>
      <dt>
        {label}
        {overridden && <span className="override-mark">edited</span>}
      </dt>
      <dd>
        {children}
        {overridden && (
          <div className="from-file small muted">
            From file: {fromFile ?? 'none'}
            {onRevert && (
              <button type="button" className="link" onClick={onRevert}>
                Revert
              </button>
            )}
          </div>
        )}
      </dd>
    </div>
  );
}

/** Text that saves when you leave the field or press Enter (D4.4: every field editable in place). */
function InlineText({
  value,
  label,
  multiline,
  onSave,
  draft,
}: {
  value: string | null;
  label: string;
  multiline?: boolean;
  onSave: (v: string | null) => void;
  /** Text put into the editor without saving it ("Use as caption"); saved on blur or Enter. */
  draft?: { text: string; n: number };
}) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  useEffect(() => {
    if (draft) setText(draft.text);
  }, [draft]);
  const commit = () => {
    if ((text.trim() || null) !== (value ?? null)) onSave(text.trim() || null);
  };
  const common = {
    'aria-label': label,
    placeholder: `Add a ${label.toLowerCase()}…`,
    value: text,
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        setText(value ?? '');
        (e.target as HTMLElement).blur();
      }
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        (e.target as HTMLElement).blur();
      }
    },
  };
  return multiline ? (
    <textarea
      className="inline-edit"
      rows={3}
      {...common}
      onChange={(e) => setText(e.target.value)}
    />
  ) : (
    <input className="inline-edit" {...common} onChange={(e) => setText(e.target.value)} />
  );
}

/**
 * People recognized by face (ADR-0016, D16.2), apart from the curated People: an editor can
 * confirm one (adding them to People, in the history) or take the face out of its group.
 */
function RecognizedPeople({
  d,
  canEdit,
  onConfirm,
}: {
  d: ItemDetail;
  canEdit: boolean;
  onConfirm: (name: string) => void;
}) {
  const qc = useQueryClient();
  const curated = new Set(d.curated.people.map((p) => p.id));
  const recognized = d.faces.filter((f) => f.person && !curated.has(f.person.id));
  if (!recognized.length) return null;
  return (
    <Field label="Recognized">
      <ul className="recognized" data-testid="recognized-people">
        {recognized.map((f) => (
          <li key={f.id} className="row tight">
            <span>{f.person!.name}</span>
            {canEdit && (
              <>
                <button
                  type="button"
                  className="small"
                  title={`Add ${f.person!.name} to People`}
                  onClick={() => onConfirm(f.person!.name)}
                >
                  Confirm
                </button>
                <button
                  type="button"
                  className="small"
                  title={`This isn’t ${f.person!.name}`}
                  onClick={async () => {
                    await api.POST('/api/faces/{id}/remove', { params: { path: { id: f.id } } });
                    void qc.invalidateQueries({ queryKey: ['item'] });
                  }}
                >
                  Not {f.person!.name}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </Field>
  );
}

/** Image info, curated fields, extracted metadata, files and history (ADR-0004, D4.4). */
export function DetailPanel({ d }: { d: ItemDetail }) {
  const lib = useLibrary();
  const moreLikeThis = (id: string) => lib.href(`/search?q=${encodeURIComponent(`similar:${id}`)}`);
  const canEdit = useCanEdit();
  const { edit, undo } = useEdit();
  const [editing, setEditing] = useState<null | 'date' | 'timeZone' | 'location'>(null);
  const [captionDraft, setCaptionDraft] = useState<{ text: string; n: number }>();
  const ex = d.extracted;
  const c = d.curated;
  const save = (req: Parameters<typeof edit>[1]) => edit([d.id], req);
  useEffect(() => {
    setEditing(null);
    setCaptionDraft(undefined);
  }, [d.id]);

  const history = useQuery({
    queryKey: ['item-history', d.id],
    queryFn: async (): Promise<ItemHistoryResponse> => {
      const { data } = await api.GET('/api/items/{id}/history', { params: { path: { id: d.id } } });
      return data ?? { edits: [] };
    },
  });

  const fileDate = ex?.takenLocal
    ? `${ex.takenLocal.slice(0, 16)}${ex.takenOffsetMinutes !== null ? ` (${offsetLabel(ex.takenOffsetMinutes)})` : ''}`
    : 'none';
  // The named place nearest the location (ADR-0016, D16.3): "City, Region, Country".
  const e = d.effective;
  const named = [...new Set([e.city, e.region, e.country].filter(Boolean))].join(', ');
  const fileCoords =
    ex?.lat != null && ex.lon != null ? `${ex.lat.toFixed(5)}, ${ex.lon.toFixed(5)}` : 'none';

  return (
    <div className="detail" data-testid="detail-panel">
      {/* More like this (ADR-0016, D16.5): a search ranked by look, open to more filters. */}
      <Link className="button secondary small more-like-this" href={moreLikeThis(d.id)}>
        More like this
      </Link>
      {canEdit && (
        <div className="row tight detail-flags">
          <button
            type="button"
            className={`toggle ${c.favorite ? 'on' : ''}`}
            aria-pressed={c.favorite}
            onClick={() => save({ set: { favorite: !c.favorite } })}
          >
            {c.favorite ? '★ Favorite' : '☆ Favorite'}
          </button>
          <button
            type="button"
            className={`toggle ${c.rejected ? 'on reject' : ''}`}
            aria-pressed={c.rejected}
            onClick={() => save({ set: { rejected: !c.rejected } })}
          >
            {c.rejected ? 'Rejected' : 'Reject'}
          </button>
          {d.inbox && (
            <button
              type="button"
              className="secondary"
              onClick={() => save({ markReviewed: true })}
            >
              Mark reviewed
            </button>
          )}
        </div>
      )}
      <dl className="info-list">
        <Field label="Title">
          {canEdit ? (
            <InlineText label="Title" value={c.title} onSave={(v) => save({ set: { title: v } })} />
          ) : (
            (c.title ?? '—')
          )}
        </Field>
        <Field label="Caption">
          {canEdit ? (
            <InlineText
              label="Caption"
              multiline
              value={c.caption}
              draft={captionDraft}
              onSave={(v) => save({ set: { caption: v } })}
            />
          ) : (
            (c.caption ?? '—')
          )}
        </Field>
        <Field label="Tags">
          {canEdit ? (
            <ChipInput
              kind="tags"
              label="Add tag"
              values={c.tags}
              onAdd={(n) => save({ addTags: [n] })}
              onRemove={(n) => save({ removeTags: [n] })}
            />
          ) : (
            c.tags.map((t) => t.name).join(', ') || '—'
          )}
        </Field>
        <Field label="People">
          {canEdit ? (
            <ChipInput
              kind="people"
              label="Add person"
              values={c.people}
              onAdd={(n) => save({ addPeople: [n] })}
              onRemove={(n) => save({ removePeople: [n] })}
            />
          ) : (
            c.people.map((t) => t.name).join(', ') || '—'
          )}
        </Field>
        <RecognizedPeople
          d={d}
          canEdit={canEdit}
          onConfirm={(name) => save({ addPeople: [name] })}
        />

        <Field
          label="Date"
          overridden={!!c.date}
          fromFile={fileDate}
          onRevert={canEdit ? () => save({ revert: ['date'] }) : undefined}
        >
          {editing === 'date' ? (
            <DateEditor
              initialLocal={c.date?.local ?? ex?.takenLocal ?? null}
              onCancel={() => setEditing(null)}
              onSave={async (date: DateInput) => {
                if (await save({ set: { date } })) setEditing(null);
              }}
            />
          ) : (
            <span className="row tight">
              <span data-testid="effective-date">
                {describeDate(d)}
                {d.effective.precision &&
                  d.effective.precision !== 'exact' &&
                  d.effective.precision !== 'day' && (
                    <span className="muted small"> (approximate)</span>
                  )}
              </span>
              {canEdit && (
                <button type="button" className="link" onClick={() => setEditing('date')}>
                  Edit
                </button>
              )}
            </span>
          )}
        </Field>

        <Field
          label="Time zone"
          overridden={!!c.timeZone}
          fromFile={offsetLabel(ex?.takenOffsetMinutes) ?? 'none (library default)'}
          onRevert={canEdit ? () => save({ revert: ['timeZone'] }) : undefined}
        >
          {editing === 'timeZone' ? (
            <TimeZoneEditor
              initial={c.timeZone ?? ''}
              onCancel={() => setEditing(null)}
              onSave={async (tz) => {
                if (await save({ set: { timeZone: tz } })) setEditing(null);
              }}
            />
          ) : (
            <span className="row tight">
              <span>{d.effective.timeZone}</span>
              {canEdit && (
                <button type="button" className="link" onClick={() => setEditing('timeZone')}>
                  Edit
                </button>
              )}
            </span>
          )}
        </Field>

        <Field
          label="Location"
          overridden={!!c.location}
          fromFile={fileCoords}
          onRevert={canEdit ? () => save({ revert: ['location'] }) : undefined}
        >
          {editing === 'location' ? (
            <LocationEditor
              initial={c.location ?? { lat: ex?.lat ?? null, lon: ex?.lon ?? null, place: null }}
              onCancel={() => setEditing(null)}
              onSave={async (loc) => {
                if (await save({ set: { location: loc } })) setEditing(null);
              }}
            />
          ) : (
            <span className="row tight">
              <span>
                {d.effective.place}
                {named && (
                  <span data-testid="effective-place-name">
                    {d.effective.place ? ' · ' : ''}
                    {named}
                  </span>
                )}
                {d.effective.lat !== null && d.effective.lon !== null && (
                  <span className="muted small">
                    {' '}
                    {d.effective.lat.toFixed(5)}, {d.effective.lon.toFixed(5)}
                  </span>
                )}
                {!d.effective.place && d.effective.lat === null && '—'}
              </span>
              {canEdit && (
                <button type="button" className="link" onClick={() => setEditing('location')}>
                  Edit
                </button>
              )}
            </span>
          )}
        </Field>

        {ex && (ex.make || ex.model) && (
          <Field label="Camera">
            {[ex.make, ex.model].filter(Boolean).join(' ')}
            {ex.lens && <div className="muted small">{ex.lens}</div>}
          </Field>
        )}
        {ex?.width && ex.height && (
          <Field label="Size">
            {ex.width} × {ex.height}
          </Field>
        )}
        <Field label="Files">
          {d.files.map((f) => (
            <div key={f.id} className="small">
              <code>{f.path}</code>{' '}
              <span className="muted">
                {f.format.toUpperCase()} · {formatBytes(f.size)}
                {f.role === 'duplicate' && ' · duplicate copy'}
                {f.missingSince && ` · missing since ${formatDateTime(f.missingSince)}`}
              </span>
            </div>
          ))}
        </Field>
        <Field label="History">
          <ul className="history" data-testid="history">
            {history.data?.edits.map((e) => (
              <li key={e.operation.id} className="small">
                <span>{e.operation.summary}</span>
                <span className="muted">
                  {' '}
                  · {formatDateTime(e.operation.createdAt)}
                  {e.operation.by !== undefined && ` · ${e.operation.by ?? 'a former member'}`}
                  {e.operation.itemCount > 1 &&
                    ` · ${e.operation.itemCount.toLocaleString()} items`}
                  {e.operation.undone && ' · undone'}
                </span>
                {canEdit && e.operation.undoable && (
                  <button type="button" className="link" onClick={() => void undo(e.operation.id)}>
                    Undo
                  </button>
                )}
              </li>
            ))}
            {d.events.map((e, i) => (
              <li key={`f${i}`} className="small muted">
                File {e.kind} · {formatDateTime(e.at)}
              </li>
            ))}
            <li className="small muted">Added to library · {formatDateTime(d.createdAt)}</li>
          </ul>
        </Field>
      </dl>
      <Suggestions
        d={d}
        canEdit={canEdit}
        onAccept={(tag) => save({ addTags: [tag] })}
        onUseCaption={(text) => setCaptionDraft((p) => ({ text, n: (p?.n ?? 0) + 1 }))}
      />
    </div>
  );
}

export function TimeZoneEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (tz: string) => void;
  onCancel: () => void;
}) {
  const [tz, setTz] = useState(initial);
  return (
    <form
      className="stack tight"
      onSubmit={(e) => {
        e.preventDefault();
        if (tz.trim()) onSave(tz.trim());
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onCancel();
      }}
    >
      <input
        aria-label="Time zone"
        list="tz-list"
        placeholder="Europe/Paris or +05:30"
        value={tz}
        onChange={(e) => setTz(e.target.value)}
        autoFocus
      />
      <datalist id="tz-list">
        {TIME_ZONES.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <p className="small muted">Keeps the local time and corrects when the photo was taken.</p>
      <div className="row tight">
        <button type="submit">Save time zone</button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function LocationEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: { lat: number | null; lon: number | null; place: string | null };
  onSave: (l: { lat: number | null; lon: number | null; place: string | null }) => void;
  onCancel: () => void;
}) {
  const [place, setPlace] = useState(initial.place ?? '');
  const [lat, setLat] = useState(initial.lat?.toString() ?? '');
  const [lon, setLon] = useState(initial.lon?.toString() ?? '');
  return (
    <form
      className="stack tight"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          place: place.trim() || null,
          lat: lat === '' ? null : Number(lat),
          lon: lon === '' ? null : Number(lon),
        });
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onCancel();
      }}
    >
      <input
        aria-label="Place"
        placeholder="Place name"
        value={place}
        onChange={(e) => setPlace(e.target.value)}
        autoFocus
      />
      <div className="row tight">
        <input
          aria-label="Latitude"
          placeholder="Latitude"
          inputMode="decimal"
          value={lat}
          onChange={(e) => setLat(e.target.value)}
        />
        <input
          aria-label="Longitude"
          placeholder="Longitude"
          inputMode="decimal"
          value={lon}
          onChange={(e) => setLon(e.target.value)}
        />
      </div>
      <div className="row tight">
        <button type="submit">Save location</button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
