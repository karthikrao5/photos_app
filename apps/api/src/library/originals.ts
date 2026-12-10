import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type { OriginalStore } from '../storage/original-store.ts';
import { createSource, type Source } from './source.ts';

/** A file's original, wherever it lives (ADR-0012, D12.1). */
export interface FileRef {
  libraryId: string;
  sourceId: string;
  path: string;
  contentHash: string;
  format: string;
}

interface SourceRow {
  id: string;
  libraryId: string;
  kind: 'upload' | 'folder';
  rootPath: string | null;
}

export interface Originals {
  open(f: FileRef, range?: { start: number; end: number }): Promise<Readable>;
  /** The original's size now, or null if it's gone (a folder file deleted outside the app). */
  size(f: FileRef): Promise<number | null>;
  /**
   * A path for tools that need one (exiftool, heif-dec). Folder files are read in place;
   * uploaded ones are copied to the in-memory /tmp and removed by `cleanup`.
   */
  localPath(f: FileRef): Promise<{ path: string; cleanup: () => Promise<void> }>;
  /** The library's folder source, for availability checks; null if none is attached. */
  folder(): Promise<{ sourceId: string; source: Source } | null>;
  /** The library's upload source id; null before approval. */
  uploadSourceId(): Promise<string | null>;
}

/**
 * Uploaded originals are in the original store (ADR-0014, D14.1); indexed folder originals are
 * read, read-only, through source.ts, never listing the uploads folder. Source rows never change
 * once created, so they're cached by id.
 */
export function createOriginals(
  db: Db,
  store: OriginalStore,
  photosRoot: string,
  uploadsDir: string,
): Originals {
  const rows = new Map<string, SourceRow>();
  const folderSources = new Map<string, Source>();

  const sourceRow = async (id: string): Promise<SourceRow> => {
    const cached = rows.get(id);
    if (cached) return cached;
    const r = await db.execute<{
      id: string;
      library_id: string;
      kind: 'upload' | 'folder';
      root_path: string | null;
    }>(sql`select id, library_id, kind, root_path from sources where id = ${id}`);
    const row = r.rows[0];
    if (!row) throw new Error(`Unknown source ${id}`);
    const s = { id: row.id, libraryId: row.library_id, kind: row.kind, rootPath: row.root_path };
    rows.set(id, s);
    return s;
  };
  const folderSource = (s: SourceRow): Source => {
    let src = folderSources.get(s.id);
    if (!src) {
      src = createSource(path.join(photosRoot, s.rootPath!), {
        exclude: path.join(photosRoot, uploadsDir),
      });
      folderSources.set(s.id, src);
    }
    return src;
  };
  const ref = (s: SourceRow, f: FileRef) => ({
    libraryId: s.libraryId,
    contentHash: f.contentHash,
    path: f.path,
  });
  const currentSource = async (kind: 'upload' | 'folder') => {
    const r = await db.execute<{ id: string }>(
      sql`select id from sources
          where kind = ${kind} and library_id = current_setting('app.library_id')::uuid`,
    );
    return r.rows[0]?.id ?? null;
  };

  return {
    async open(f, range) {
      const s = await sourceRow(f.sourceId);
      if (s.kind === 'folder') return folderSource(s).openRead(f.path, range);
      return store.open(ref(s, f), range);
    },

    async size(f) {
      const s = await sourceRow(f.sourceId);
      if (s.kind === 'folder') {
        try {
          return (await folderSource(s).stat(f.path)).size;
        } catch {
          return null;
        }
      }
      return store.size(ref(s, f));
    },

    async localPath(f) {
      const s = await sourceRow(f.sourceId);
      if (s.kind === 'folder') {
        return { path: folderSource(s).absolute(f.path), cleanup: async () => {} };
      }
      const onDisk = store.diskPath(ref(s, f));
      if (onDisk) return { path: onDisk, cleanup: async () => {} };
      const ext = path.extname(f.path) || `.${f.format}`;
      const tmp = path.join(tmpdir(), `photos-${randomUUID()}${ext}`);
      try {
        await pipeline(await store.open(ref(s, f)), createWriteStream(tmp, { flags: 'wx' }));
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
      return { path: tmp, cleanup: () => rm(tmp, { force: true }) };
    },

    async folder() {
      const id = await currentSource('folder');
      if (!id) return null;
      return { sourceId: id, source: folderSource(await sourceRow(id)) };
    },

    uploadSourceId: () => currentSource('upload'),
  };
}
