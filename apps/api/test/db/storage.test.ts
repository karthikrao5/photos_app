import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { keys } from '../../src/storage/blob-store.ts';
import { testStores } from './storage.ts';

/** The object store contract (ADR-0012, D12.2, D12.5), against the dev SeaweedFS. */
const { blob } = testStores();
const unique = () => `test-${randomUUID()}`;

async function stagingKeys(): Promise<Set<string>> {
  const out = new Set<string>();
  for await (const o of blob.list('staging/')) out.add(o.key);
  return out;
}

describe('object store', () => {
  it('putIfAbsent never replaces an object; of two concurrent writes one loses', async () => {
    const key = keys.original(unique(), 'a'.repeat(64));
    const results = await Promise.all([
      blob.putIfAbsent(key, Buffer.from('first')),
      blob.putIfAbsent(key, Buffer.from('second')),
    ]);
    expect(results.sort()).toEqual(['created', 'exists']);
    const kept = (await blob.getBuffer(key)).toString();
    expect(['first', 'second']).toContain(kept);
    expect(await blob.putIfAbsent(key, Buffer.from('third'))).toBe('exists');
    expect((await blob.getBuffer(key)).toString()).toBe(kept);
  });

  it('stages while hashing, promotes without overwriting, and removes the staged copy', async () => {
    const body = Buffer.from('hello photos');
    const staged = await blob.putStaged(Readable.from([body.subarray(0, 5), body.subarray(5)]));
    expect(staged.key).toMatch(/^staging\//);
    expect(staged.size).toBe(body.length);
    expect(staged.sha256).toBe(
      (await import('node:crypto')).createHash('sha256').update(body).digest('hex'),
    );
    expect(staged.head.toString()).toBe('hello photos');

    const final = keys.original(unique(), staged.sha256);
    expect(await blob.promote(staged.key, final)).toBe('created');
    expect(await blob.head(staged.key)).toBeNull();
    expect((await blob.getBuffer(final)).toString()).toBe('hello photos');

    // A second promote to the same key keeps the first object.
    const again = await blob.putStaged(Readable.from([Buffer.from('other content')]));
    expect(await blob.promote(again.key, final)).toBe('exists');
    expect(await blob.head(again.key)).toBeNull();
    expect((await blob.getBuffer(final)).toString()).toBe('hello photos');
  });

  it('serves byte ranges', async () => {
    const key = keys.original(unique(), 'b'.repeat(64));
    await blob.putIfAbsent(key, Buffer.from('0123456789'));
    const chunks: Buffer[] = [];
    for await (const c of await blob.get(key, { start: 2, end: 5 })) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('2345');
  });

  it('an abandoned upload leaves nothing behind', async () => {
    const before = await stagingKeys();
    const failing = new Readable({
      read() {
        this.push(Buffer.alloc(1024, 1));
        this.destroy(new Error('client went away'));
      },
    });
    await expect(blob.putStaged(failing)).rejects.toThrow();
    const after = await stagingKeys();
    expect([...after].filter((k) => !before.has(k))).toEqual([]);
  });

  it('refuses to remove anything but staging, generated images and dumps', async () => {
    const key = keys.original(unique(), 'c'.repeat(64));
    await blob.putIfAbsent(key, Buffer.from('keep'));
    await expect(blob.remove(key)).rejects.toThrow(/originals are kept/);
    await expect(blob.removePrefix('originals/')).rejects.toThrow();
    expect(await blob.head(key)).not.toBeNull();
  });
});
