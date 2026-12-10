import type { Dirent, ReadStream, Stats } from 'node:fs';
import { createReadStream } from 'node:fs';
import { open, opendir, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Reads indexed folders in the originals folder, and can only read (ADR-0014, D14.2). Files are
 * opened with flag 'r' and nothing here can write, rename or delete. A test
 * (test/readonly-guard.test.ts) keeps it that way. The one module that adds files to the
 * originals folder is storage/original-store.ts, and only inside the uploads folder, which an
 * indexed folder never lists (`exclude`).
 */
export interface Source {
  readonly root: string;
  /** Absolute path for read-only consumers (hashing, EXIF, image decoding). */
  absolute(rel: string): string;
  isAvailable(): Promise<boolean>;
  stat(rel: string): Promise<Stats>;
  list(rel: string): AsyncIterable<Dirent>;
  readHead(rel: string, bytes: number): Promise<Buffer>;
  openRead(rel: string, range?: { start: number; end: number }): ReadStream;
}

/** Names never indexed: hidden files, NAS and OS housekeeping folders. */
const SKIP = new Set([
  '@eaDir',
  '#recycle',
  '#snapshot',
  '$RECYCLE.BIN',
  'System Volume Information',
  'lost+found',
]);
export const isSkippedName = (name: string) => name.startsWith('.') || SKIP.has(name);

export function createSource(root: string, opts: { exclude?: string } = {}): Source {
  const base = path.resolve(root);
  const excluded = opts.exclude ? path.resolve(opts.exclude) : null;
  const absolute = (rel: string) => {
    const abs = path.resolve(base, rel);
    if (abs !== base && !abs.startsWith(base + path.sep)) {
      throw new Error(`Path escapes the photos folder: ${rel}`);
    }
    return abs;
  };

  return {
    root: base,
    absolute,
    async isAvailable() {
      try {
        const s = await stat(base);
        if (!s.isDirectory()) return false;
        const dir = await opendir(base);
        await dir.close();
        return true;
      } catch {
        return false;
      }
    },
    stat: (rel) => stat(absolute(rel)),
    async *list(rel) {
      const dir = absolute(rel);
      for await (const entry of await opendir(dir)) {
        // The uploads folder is never part of an indexed folder (D14.2).
        if (excluded && path.join(dir, entry.name) === excluded) continue;
        yield entry;
      }
    },
    async readHead(rel, bytes) {
      const fh = await open(absolute(rel), 'r');
      try {
        const buf = Buffer.alloc(bytes);
        const { bytesRead } = await fh.read(buf, 0, bytes, 0);
        return buf.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
    },
    openRead: (rel, range) => createReadStream(absolute(rel), { flags: 'r', ...range }),
  };
}
