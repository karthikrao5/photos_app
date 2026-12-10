import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0014 D14.2: the originals folder is only added to. Indexed folders are read by one module
 * that can only read; uploads are written by one module that can only create, and it is only
 * ever handed the uploads folder.
 */
const SRC = path.resolve(import.meta.dirname, '../src');

async function sourceFiles(dir = SRC): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await sourceFiles(p)));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

const rel = (p: string) => path.relative(SRC, p);

describe('originals folder guard (D14.2)', () => {
  it('library/source.ts only imports read operations', async () => {
    const code = await readFile(path.join(SRC, 'library/source.ts'), 'utf8');
    const imported = [
      ...code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'node:fs(?:\/promises)?'/g),
    ]
      .flatMap((m) => m[1]!.split(','))
      .map((s) => s.replace(/^\s*type\s+/, '').trim())
      .filter(Boolean);
    const allowed = new Set([
      'Dirent',
      'ReadStream',
      'Stats',
      'createReadStream',
      'open',
      'opendir',
      'stat',
    ]);
    expect(imported.filter((i) => !allowed.has(i))).toEqual([]);
    // open() only with the read flag.
    const opens = [...code.matchAll(/\bawait open\((.+)\);/g)];
    expect(opens.length).toBeGreaterThan(0);
    for (const m of opens) expect(m[1]).toMatch(/, 'r'$/);
    expect(code).not.toMatch(/flags:\s*'(?!r')/);
  });

  it('only the wiring and source.ts know where the photos folder is', async () => {
    const allowed = new Set([
      'config.ts',
      'library/source.ts',
      'system/checks.ts', // access() checks only: readable, and that it is NOT writable
      'routes/system.ts', // type of the status config
      'cli.ts', // libraries:attach-folder checks the folder through createSource
      'storage/originals-config.ts', // hands the uploads folder to the folder store
      'server-app.ts',
      'worker.ts',
    ]);
    const offenders: string[] = [];
    for (const f of await sourceFiles()) {
      if (allowed.has(rel(f))) continue;
      if (/PHOTOS_SOURCE_DIR/.test(await readFile(f, 'utf8'))) offenders.push(rel(f));
    }
    expect(offenders).toEqual([]);
  });

  it('the folder store is only handed the uploads folder', async () => {
    const code = await readFile(path.join(SRC, 'storage/originals-config.ts'), 'utf8');
    const lines = code.split('\n').filter((l) => l.includes('PHOTOS_SOURCE_DIR'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /folderOriginalStore\(path\.join\(config\.PHOTOS_SOURCE_DIR, config\.PHOTOS_UPLOADS_DIR\)\)/,
    );
    for (const f of await sourceFiles()) {
      if (rel(f) === 'storage/originals-config.ts' || rel(f) === 'storage/original-store.ts')
        continue;
      expect(await readFile(f, 'utf8'), rel(f)).not.toMatch(/folderOriginalStore\(/);
    }
  });

  it('storage/original-store.ts can only create files, and only removes its staging files', async () => {
    const code = await readFile(path.join(SRC, 'storage/original-store.ts'), 'utf8');
    const imported = [
      ...code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'node:fs(?:\/promises)?'/g),
    ]
      .flatMap((m) => m[1]!.split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    // link() fails rather than replace; no rename, copy, write-over, truncate, rm or chmod.
    const allowed = new Set([
      'createReadStream',
      'createWriteStream',
      'link',
      'mkdir',
      'open',
      'stat',
      'unlink',
    ]);
    expect(imported.filter((i) => !allowed.has(i))).toEqual([]);
    for (const m of code.matchAll(/createWriteStream\(([^)]*)\)/g)) {
      expect(m[1]).toMatch(/flags: 'wx'/);
    }
    for (const m of code.matchAll(/createReadStream\(([^)]*)\)/g)) {
      expect(m[1]).toMatch(/flags: 'r'|fd: fh/);
    }
    const opens = [...code.matchAll(/\bawait open\((.+)\);/g)];
    expect(opens.length).toBeGreaterThan(0);
    for (const m of opens) expect(m[1]).toMatch(/, 'r'$/);
    // Only staged uploads are ever removed: never an original.
    const unlinks = [...code.matchAll(/\bunlink\(([^)]*\)?)\)/g)].map((m) => m[1]);
    expect(unlinks.length).toBeGreaterThan(0);
    for (const u of unlinks) expect(u).toMatch(/^staged\(s\.token\)$|^file$/);
  });

  it('the wiring only hands the photos root to the read-only readers and status checks', async () => {
    const allowedUse =
      /createOriginals\(\w+, \w+, config\.PHOTOS_SOURCE_DIR, config\.PHOTOS_UPLOADS_DIR\)|createSource\(path\.join\(config\.PHOTOS_SOURCE_DIR, rel\)\)|checks\.pathAccess\(config\.PHOTOS_SOURCE_DIR\)/g;
    for (const f of ['server-app.ts', 'worker.ts', 'cli.ts']) {
      // One line per call, whatever the formatter did.
      const code = (await readFile(path.join(SRC, f), 'utf8'))
        .replace(/\s*\n\s*/g, ' ')
        .replace(/\(\s+/g, '(')
        .replace(/,?\s+\)/g, ')');
      const uses = code.match(/PHOTOS_SOURCE_DIR/g)?.length ?? 0;
      const allowed = code.match(allowedUse)?.length ?? 0;
      expect(allowed, f).toBe(uses);
    }
  });
});

/**
 * ADR-0012 D12.2: uploaded originals are never deleted or replaced. Only blob-store.ts talks to
 * S3 directly, its remove() refuses anything outside staging/, derived/ and db/, and no caller
 * passes it an original's key.
 */
describe('storage guard (D12.2)', () => {
  it('only storage/blob-store.ts uses the S3 client', async () => {
    const offenders: string[] = [];
    for (const f of await sourceFiles()) {
      if (rel(f) === 'storage/blob-store.ts') continue;
      if (/@aws-sdk\//.test(await readFile(f, 'utf8'))) offenders.push(rel(f));
    }
    expect(offenders).toEqual([]);
  });

  it('remove() only accepts removable prefixes, and nobody removes originals', async () => {
    const store = await readFile(path.join(SRC, 'storage/blob-store.ts'), 'utf8');
    expect(store).toMatch(/const REMOVABLE = \/\^\(staging\|derived\|db\)\\\/\/;/);
    for (const f of await sourceFiles()) {
      const code = await readFile(f, 'utf8');
      for (const m of code.matchAll(/\.remove(?:Prefix)?\(([^)]*)\)/g)) {
        expect(m[1], `${rel(f)}: ${m[0]}`).not.toMatch(/original/i);
      }
      // Every S3 write in blob-store.ts is conditional: none can replace an object.
      if (rel(f) === 'storage/blob-store.ts') {
        for (const m of code.matchAll(/new (PutObjectCommand|CopyObjectCommand)\(\{([^]*?)\}\)/g)) {
          expect(m[2], m[1]).toMatch(/IfNoneMatch: '\*'/);
        }
      }
    }
  });
});
