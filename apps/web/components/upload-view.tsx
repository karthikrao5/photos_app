'use client';

import { errorMessage } from '@photos/api-client';
import Link from 'next/link';
import { type DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/browser-api';
import { formatBytes } from '@/lib/format';
import { useCan } from '@/lib/role';
import { useLibrary } from '@/lib/use-library';
import { useLibraryVersion, useToast } from './toasts';

/** One file to upload, at its path inside what was chosen ("Trip/Day 1/IMG_1.jpg"). */
interface Entry {
  file: File;
  path: string;
}
type Outcome =
  | { state: 'done' }
  | { state: 'skipped' }
  | { state: 'refused'; message: string }
  | { state: 'failed'; message: string };

const CONCURRENCY = 3;
const CHECK_BATCH = 1000;
const RETRIES = 2;

/** Hidden files (.DS_Store, ._IMG_1.jpg) and anything under a hidden folder are never sent. */
const isHidden = (p: string) => p.split('/').some((s) => s.startsWith('.'));

/** Sends one file's bytes; resolves with the response, rejects on a network error or abort. */
function send(
  url: string,
  file: File,
  onProgress: (sent: number) => void,
  signal: AbortSignal,
): Promise<{ status: number; body: { error?: string; message?: string } }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let body = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(new Error('The connection dropped.'));
    xhr.onabort = () => reject(new DOMException('Stopped', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

/** Every file under dropped items, with paths kept (folders are walked). */
async function droppedEntries(items: DataTransferItemList): Promise<Entry[]> {
  const out: Entry[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) =>
        (entry as FileSystemFileEntry).file(res, rej),
      );
      out.push({ file, path: entry.fullPath.replace(/^\/+/, '') });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries returns a batch at a time; empty means done.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) =>
          reader.readEntries(res, rej),
        );
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  const roots = [...items]
    .map((i) => i.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => !!e);
  for (const e of roots) await walk(e);
  return out;
}

/**
 * Uploading photos and whole folders (ADR-0014, D14.4). Folders keep their structure under
 * Uploads in the Folders view; photos go to the Inbox. Files already stored at their path are
 * skipped, so choosing the same folder again continues an interrupted upload.
 */
export function UploadView() {
  const lib = useLibrary();
  const editor = useCan('editor');
  const toast = useToast();
  const { bump } = useLibraryVersion();
  const [phase, setPhase] = useState<'idle' | 'checking' | 'uploading' | 'finished' | 'stopped'>(
    'idle',
  );
  const [entries, setEntries] = useState<Entry[]>([]);
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>(new Map());
  const [sentBytes, setSentBytes] = useState(0);
  const [hiddenSkipped, setHiddenSkipped] = useState(0);
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const inProgress = useRef(new Map<string, number>());
  const doneBytes = useRef(0);

  useEffect(() => () => abort.current?.abort(), []);

  const run = useCallback(
    async (chosen: Entry[]) => {
      const seen = new Set<string>();
      let hidden = 0;
      const list: Entry[] = [];
      for (const e of chosen) {
        if (isHidden(e.path)) hidden++;
        else if (!seen.has(e.path)) {
          seen.add(e.path);
          list.push(e);
        }
      }
      if (!list.length) {
        toast({ message: 'No photos to upload there.', tone: 'error' });
        return;
      }
      const ctrl = new AbortController();
      abort.current = ctrl;
      const results = new Map<string, Outcome>();
      inProgress.current = new Map();
      doneBytes.current = 0;
      setEntries(list);
      setHiddenSkipped(hidden);
      setOutcomes(new Map());
      setSentBytes(0);
      setPhase('checking');

      // What's already stored: not sent again (resuming).
      for (let i = 0; i < list.length; i += CHECK_BATCH) {
        const batch = list.slice(i, i + CHECK_BATCH);
        const { data, error } = await api.POST('/api/uploads/check', {
          body: { files: batch.map((e) => ({ path: e.path, size: e.file.size })) },
        });
        if (ctrl.signal.aborted) return;
        if (!data) {
          toast({ message: errorMessage(error), tone: 'error' });
          setPhase('idle');
          return;
        }
        for (const p of data.stored) results.set(p, { state: 'skipped' });
        for (const p of data.taken) {
          results.set(p, {
            state: 'refused',
            message: 'A different file is already stored at this path.',
          });
        }
      }
      for (const e of list) if (results.has(e.path)) doneBytes.current += e.file.size;
      setOutcomes(new Map(results));
      setSentBytes(doneBytes.current);
      setPhase('uploading');

      const todo = list.filter((e) => !results.has(e.path));
      let next = 0;
      let lastPaint = 0;
      const paint = (force = false) => {
        const now = performance.now();
        if (!force && now - lastPaint < 200) return;
        lastPaint = now;
        let partial = 0;
        for (const v of inProgress.current.values()) partial += v;
        setSentBytes(doneBytes.current + partial);
        setOutcomes(new Map(results));
      };
      const worker = async () => {
        while (next < todo.length && !ctrl.signal.aborted) {
          const e = todo[next++]!;
          let outcome: Outcome | null = null;
          for (let attempt = 0; attempt <= RETRIES && !outcome; attempt++) {
            try {
              const r = await send(
                lib.api(`/uploads/file?path=${encodeURIComponent(e.path)}`),
                e.file,
                (sent) => {
                  inProgress.current.set(e.path, sent);
                  paint();
                },
                ctrl.signal,
              );
              if (r.status === 201) outcome = { state: 'done' };
              else if (r.status >= 500 && r.status !== 507 && attempt < RETRIES) continue;
              else {
                outcome = {
                  state: r.status >= 500 && r.status !== 507 ? 'failed' : 'refused',
                  message: r.body.message ?? `The server answered ${r.status}.`,
                };
              }
            } catch (err) {
              if (ctrl.signal.aborted) return;
              if (attempt === RETRIES)
                outcome = { state: 'failed', message: (err as Error).message };
            }
          }
          inProgress.current.delete(e.path);
          if (outcome) {
            results.set(e.path, outcome);
            doneBytes.current += e.file.size;
          }
          paint();
          // Out of storage: the rest would be refused too.
          if (outcome?.state === 'refused' && outcome.message.includes('storage')) ctrl.abort();
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      paint(true);
      const uploaded = [...results.values()].filter((o) => o.state === 'done').length;
      if (uploaded) bump();
      if (ctrl.signal.aborted) {
        setPhase('stopped');
        return;
      }
      setPhase('finished');
      toast({
        message: `Uploaded ${uploaded.toLocaleString()} file${uploaded === 1 ? '' : 's'}`,
      });
    },
    [lib, toast, bump],
  );

  if (!editor) {
    return (
      <main className="narrow">
        <h1>Upload</h1>
        <p className="muted">Editors and admins can upload photos to this library.</p>
      </main>
    );
  }

  const fromInput = (files: FileList | null) => {
    if (!files?.length) return;
    void run([...files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
  };
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    void run(await droppedEntries(e.dataTransfer.items));
  };

  const busy = phase === 'checking' || phase === 'uploading';
  const totalBytes = entries.reduce((n, e) => n + e.file.size, 0);
  const counts = { done: 0, skipped: 0, refused: 0, failed: 0 };
  for (const o of outcomes.values()) counts[o.state]++;
  const problems = [...outcomes.entries()].filter(
    (x): x is [string, Extract<Outcome, { message: string }>] =>
      x[1].state === 'refused' || x[1].state === 'failed',
  );
  const failed = entries.filter((e) => outcomes.get(e.path)?.state === 'failed');
  const remaining = entries.filter((e) => !outcomes.has(e.path));

  return (
    <main className="narrow">
      <h1>Upload</h1>
      <p className="muted">
        Choose photos or a whole folder. Folders keep their structure under <em>Uploads</em> in
        Folders, and new photos go to the Inbox. Files already uploaded are skipped, so choosing the
        same folder again continues where an upload stopped.
      </p>

      <div
        className={`drop-zone${dragging ? ' dragging' : ''}`}
        data-testid="upload-drop"
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <p>Drop photos or folders here, or</p>
        <div className="row tight">
          <label className={`button${busy ? ' disabled' : ''}`}>
            Choose photos
            <input
              type="file"
              multiple
              hidden
              disabled={busy}
              accept="image/*,video/*,.heic,.heif"
              data-testid="upload-files"
              onChange={(e) => {
                fromInput(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
          <label className={`button secondary${busy ? ' disabled' : ''}`}>
            Choose a folder
            <input
              type="file"
              hidden
              disabled={busy}
              ref={(el) => el?.setAttribute('webkitdirectory', '')}
              data-testid="upload-folder"
              onChange={(e) => {
                fromInput(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </div>

      {phase !== 'idle' && (
        <section className="card" data-testid="upload-progress" data-phase={phase}>
          <div className="card-head">
            <h2>
              {phase === 'checking'
                ? 'Checking what’s already uploaded…'
                : phase === 'uploading'
                  ? 'Uploading…'
                  : phase === 'stopped'
                    ? 'Stopped'
                    : 'Done'}
            </h2>
            {busy && (
              <button type="button" className="secondary" onClick={() => abort.current?.abort()}>
                Stop
              </button>
            )}
          </div>
          <progress value={sentBytes} max={totalBytes || 1} />
          <p className="small">
            {formatBytes(Math.min(sentBytes, totalBytes))} of {formatBytes(totalBytes)} ·{' '}
            {entries.length.toLocaleString()} file{entries.length === 1 ? '' : 's'}
          </p>
          <p data-testid="upload-counts">
            {counts.done.toLocaleString()} uploaded · {counts.skipped.toLocaleString()} already
            there
            {counts.refused > 0 && ` · ${counts.refused.toLocaleString()} refused`}
            {counts.failed > 0 && ` · ${counts.failed.toLocaleString()} failed`}
            {hiddenSkipped > 0 && ` · ${hiddenSkipped.toLocaleString()} hidden skipped`}
          </p>
          {!busy && (
            <div className="row tight">
              {counts.done > 0 && (
                <Link className="button" href={lib.href('/inbox')}>
                  Go to the Inbox
                </Link>
              )}
              {phase === 'stopped' && remaining.length + failed.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void run([...failed, ...remaining])}
                >
                  Continue
                </button>
              )}
              {phase === 'finished' && failed.length > 0 && (
                <button type="button" className="secondary" onClick={() => void run(failed)}>
                  Try the failed ones again
                </button>
              )}
            </div>
          )}
          {problems.length > 0 && (
            <details open={problems.length <= 20} data-testid="upload-problems">
              <summary>
                {problems.length.toLocaleString()} file{problems.length === 1 ? '' : 's'} not
                uploaded
              </summary>
              <ul className="upload-problems">
                {problems.slice(0, 500).map(([p, o]) => (
                  <li key={p}>
                    <code>{p}</code>: {o.message}
                  </li>
                ))}
              </ul>
              {problems.length > 500 && (
                <p className="muted small">…and {problems.length - 500} more.</p>
              )}
            </details>
          )}
        </section>
      )}
    </main>
  );
}
