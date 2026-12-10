import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSource } from '../src/library/source.ts';
import { folderOriginalStore } from '../src/storage/original-store.ts';

/** ADR-0014 D14.1–D14.2: uploads in the originals folder are only ever added. */
let root: string;
let uploads: string;
const LIB = randomUUID();
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const body = (b: Buffer) => Readable.from([b]);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'photos-originals-'));
  uploads = path.join(root, 'Uploads');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(store: ReturnType<typeof folderOriginalStore>, p: string, b: Buffer) {
  const staged = await store.stage(body(b));
  return store.commit(staged, { libraryId: LIB, contentHash: staged.sha256, path: p });
}

describe('folder original store', () => {
  it('writes an upload at its path under the library folder, keeping folder structure', async () => {
    const store = folderOriginalStore(uploads);
    const b = Buffer.from('holiday photo');
    expect(await put(store, 'Holiday/Day 1/IMG_1.jpg', b)).toBe('created');
    const file = path.join(uploads, LIB, 'Holiday/Day 1/IMG_1.jpg');
    expect(await readFile(file)).toEqual(b);
    const ref = { libraryId: LIB, contentHash: sha(b), path: 'Holiday/Day 1/IMG_1.jpg' };
    expect(await store.size(ref)).toBe(b.length);
    expect(store.diskPath(ref)).toBe(file);
    const chunks: Buffer[] = [];
    for await (const c of await store.open(ref, { start: 0, end: 6 })) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('holiday');
  });

  it('never replaces a file: same content is "exists", different content is "conflict"', async () => {
    const store = folderOriginalStore(uploads);
    const first = Buffer.from('first');
    await put(store, 'a.jpg', first);
    const file = path.join(uploads, LIB, 'a.jpg');
    const before = await stat(file);
    expect(await put(store, 'a.jpg', Buffer.from('first'))).toBe('exists');
    expect(await put(store, 'a.jpg', Buffer.from('second'))).toBe('conflict');
    expect(await readFile(file)).toEqual(first);
    expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
  });

  it('never touches a file it did not create, even one already at the path', async () => {
    const store = folderOriginalStore(uploads);
    const file = path.join(uploads, LIB, 'mine.jpg');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'put there by the owner');
    expect(await put(store, 'mine.jpg', Buffer.from('upload'))).toBe('conflict');
    expect(await readFile(file, 'utf8')).toBe('put there by the owner');
  });

  it('leaves no staging files behind, whatever happens', async () => {
    const store = folderOriginalStore(uploads);
    await put(store, 'a.jpg', Buffer.from('a'));
    await put(store, 'a.jpg', Buffer.from('b'));
    const discarded = await store.stage(body(Buffer.from('c')));
    await store.discard(discarded);
    const failing = new Readable({
      read() {
        this.destroy(new Error('connection dropped'));
      },
    });
    await expect(store.stage(failing)).rejects.toThrow('connection dropped');
    expect(await readdir(path.join(uploads, '.staging'))).toEqual([]);
  });

  it('refuses paths outside the library folder', async () => {
    const store = folderOriginalStore(uploads);
    const staged = await store.stage(body(Buffer.from('x')));
    for (const p of ['../escape.jpg', '../../outside.jpg', '/etc/passwd']) {
      await expect(
        store.commit(staged, { libraryId: LIB, contentHash: staged.sha256, path: p }),
      ).rejects.toThrow(/Not a path in the uploads folder/);
    }
    await expect(
      store.commit(staged, { libraryId: '../x', contentHash: staged.sha256, path: 'a.jpg' }),
    ).rejects.toThrow(/Not a path in the uploads folder/);
    expect(await readdir(root)).toEqual(['Uploads']);
  });

  it('restores an original only if it is missing, and only with matching content', async () => {
    const store = folderOriginalStore(uploads);
    const b = Buffer.from('backed up');
    const ref = { libraryId: LIB, contentHash: sha(b), path: 'r/a.jpg' };
    await expect(store.restore(ref, body(Buffer.from('tampered')))).rejects.toThrow(/SHA-256/);
    expect(await store.size(ref)).toBeNull();
    expect(await store.restore(ref, body(b))).toBe('created');
    expect(await store.restore(ref, body(b))).toBe('exists');
    expect(await readFile(path.join(uploads, LIB, 'r/a.jpg'))).toEqual(b);
  });
});

describe('indexed folders never include the uploads folder', () => {
  it('a folder attached at the photos root lists everything but Uploads', async () => {
    await mkdir(path.join(root, 'Trips'), { recursive: true });
    await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
    await mkdir(path.join(uploads, LIB), { recursive: true });
    await writeFile(path.join(uploads, LIB, 'b.jpg'), 'b');
    const source = createSource(root, { exclude: uploads });
    const names = [];
    for await (const e of source.list('')) names.push(e.name);
    expect(names).toEqual(['Trips']);
  });
});
