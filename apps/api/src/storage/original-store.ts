import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, open, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type BlobStore, keys } from './blob-store.ts';

/**
 * Where uploaded originals are kept (ADR-0014, D14.1): object storage, by content, or the
 * originals folder, by path. Both only ever add: nothing here can replace, move or delete a
 * stored original (D12.2, D14.2). Staged uploads, which aren't originals yet, are the only
 * thing either can remove.
 */
export interface OriginalRef {
  libraryId: string;
  contentHash: string;
  /** The upload's path in its library ("Phone/IMG_1.HEIC"), '/'-separated and normalized. */
  path: string;
}

export interface StagedOriginal {
  sha256: string;
  size: number;
  /** The first bytes, for recognising the format. */
  head: Buffer;
  /** Opaque to callers: where the store keeps it until commit or discard. */
  token: string;
}

export interface OriginalStore {
  readonly kind: 'folder' | 's3';
  /** Streams the body to a staging place while hashing it. */
  stage(body: Readable): Promise<StagedOriginal>;
  /**
   * Makes a staged upload the original for `ref`. Something already there is never replaced:
   * 'exists' when it has the same content, 'conflict' when it doesn't. The staged copy is gone
   * afterwards either way.
   */
  commit(staged: StagedOriginal, ref: OriginalRef): Promise<'created' | 'exists' | 'conflict'>;
  /** Drops a staged upload that won't become an original. */
  discard(staged: StagedOriginal): Promise<void>;
  open(ref: OriginalRef, range?: { start: number; end: number }): Promise<Readable>;
  /** Its size, or null if it isn't there. */
  size(ref: OriginalRef): Promise<number | null>;
  /**
   * Writes an original back from a backup, only if nothing is there. The content must match
   * `ref.contentHash`, or nothing is written and it throws.
   */
  restore(ref: OriginalRef, body: Readable): Promise<'created' | 'exists' | 'conflict'>;
  /** A path on disk, for tools that need one; null when the original is in object storage. */
  diskPath(ref: OriginalRef): string | null;
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { flags: 'r' })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Hashes a stream as it passes, keeping its first bytes. */
function hashingTap(headBytes = 64) {
  const hash = createHash('sha256');
  const head: Buffer[] = [];
  let size = 0;
  let headLen = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      size += chunk.length;
      if (headLen < headBytes) {
        head.push(chunk.subarray(0, headBytes - headLen));
        headLen += Math.min(chunk.length, headBytes - headLen);
      }
      cb(null, chunk);
    },
  });
  return { tap, done: () => ({ sha256: hash.digest('hex'), size, head: Buffer.concat(head) }) };
}

/** Object storage: `originals/<library>/<hh>/<sha256>`, one object per content (D12.5). */
export function s3OriginalStore(blob: BlobStore): OriginalStore {
  const key = (r: OriginalRef) => keys.original(r.libraryId, r.contentHash);
  return {
    kind: 's3',
    async stage(body) {
      const s = await blob.putStaged(body);
      return { sha256: s.sha256, size: s.size, head: s.head, token: s.key };
    },
    // Keyed by content: whatever is at the key has this content.
    commit: (staged, ref) => blob.promote(staged.token, key(ref)),
    discard: (staged) => blob.remove(staged.token),
    open: (ref, range) => blob.get(key(ref), range),
    async size(ref) {
      return (await blob.head(key(ref)))?.size ?? null;
    },
    async restore(ref, body) {
      const s = await blob.putStaged(body);
      if (s.sha256 !== ref.contentHash) {
        await blob.remove(s.key);
        throw new Error(`content doesn't match its SHA-256 (${s.sha256})`);
      }
      return blob.promote(s.key, key(ref));
    },
    diskPath: () => null,
  };
}

/**
 * The originals folder (D14.2): uploads go under `<root>/<library>/<path>`, where root is the
 * uploads folder inside the photos folder. The ONLY code that writes to the photos folder, and
 * it only creates: new files are linked into place (`link` fails rather than replace) and
 * written with 'wx'. It removes only its own staging files, in `<root>/.staging`, which scans
 * skip like every hidden name. A test (test/readonly-guard.test.ts) keeps it that way.
 */
export function folderOriginalStore(uploadsRoot: string): OriginalStore {
  const root = path.resolve(uploadsRoot);
  const stagingDir = path.join(root, '.staging');
  const target = (ref: OriginalRef) => {
    const lib = path.join(root, ref.libraryId);
    const abs = path.resolve(lib, ref.path);
    if (!/^[0-9a-f-]{36}$/.test(ref.libraryId) || !abs.startsWith(lib + path.sep)) {
      throw new Error(`Not a path in the uploads folder: ${ref.libraryId}/${ref.path}`);
    }
    return abs;
  };
  const staged = (token: string) => {
    const abs = path.resolve(stagingDir, token);
    if (path.dirname(abs) !== stagingDir || !/^[0-9a-f-]{36}$/.test(token)) {
      throw new Error(`Not a staged upload: ${token}`);
    }
    return abs;
  };
  /** Links the staged file at `to`: atomic, and fails with EEXIST instead of replacing. */
  const place = async (from: string, to: string): Promise<'created' | 'exists'> => {
    await mkdir(path.dirname(to), { recursive: true });
    try {
      await link(from, to);
      return 'created';
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
      throw err;
    }
  };
  const writeStaged = async (body: Readable) => {
    await mkdir(stagingDir, { recursive: true });
    const token = randomUUID();
    const file = staged(token);
    const { tap, done } = hashingTap();
    body.on('error', (e) => tap.destroy(e));
    try {
      await pipeline(body, tap, createWriteStream(file, { flags: 'wx' }));
    } catch (err) {
      await unlink(file).catch(() => {});
      throw err;
    }
    return { token, ...done() };
  };

  return {
    kind: 'folder',
    stage: writeStaged,
    async commit(s, ref) {
      try {
        const r = await place(staged(s.token), target(ref));
        if (r === 'created') return r;
        // Left there by an attempt that stopped before recording it: the same file, or not.
        return (await sha256Of(target(ref))) === s.sha256 ? 'exists' : 'conflict';
      } finally {
        await unlink(staged(s.token)).catch(() => {});
      }
    },
    async discard(s) {
      await unlink(staged(s.token)).catch(() => {});
    },
    async open(ref, range) {
      // Opened first, so a missing file fails here rather than mid-stream.
      const fh = await open(target(ref), 'r');
      return createReadStream('', { fd: fh, ...range });
    },
    async size(ref) {
      try {
        return (await stat(target(ref))).size;
      } catch {
        return null;
      }
    },
    async restore(ref, body) {
      const s = await writeStaged(body);
      try {
        if (s.sha256 !== ref.contentHash) {
          throw new Error(`content doesn't match its SHA-256 (${s.sha256})`);
        }
        const r = await place(staged(s.token), target(ref));
        if (r === 'created') return r;
        return (await sha256Of(target(ref))) === s.sha256 ? 'exists' : 'conflict';
      } finally {
        await unlink(staged(s.token)).catch(() => {});
      }
    },
    diskPath: (ref) => target(ref),
  };
}
