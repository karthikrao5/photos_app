import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Faces never leave the installation (ADR-0016, D16.1; plan rule 8): the face module doesn't
 * import the analysis model client, nor make network requests of its own.
 */
const dir = path.resolve(import.meta.dirname, '../src/faces');

describe('the face module', () => {
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    it(`${f} stays on the installation`, () => {
      const src = readFileSync(path.join(dir, f), 'utf8');
      const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
      expect(imports.filter((i) => /analysis\//.test(i) || /model-client/.test(i))).toEqual([]);
      expect(imports.filter((i) => /^(node:)?(http|https|net|dgram)$/.test(i))).toEqual([]);
      expect(src).not.toMatch(/\bfetch\(/);
    });
  }
});
