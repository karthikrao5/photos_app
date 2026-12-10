import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Analysis produces suggestions and never changes curated data (ADR-0015, D15.3): accepting
 * a suggestion goes through the edit service like any other edit. The analysis code may not
 * name curated tables at all.
 */
const dir = path.join(import.meta.dirname, '../src/analysis');
const CURATED_SCHEMA = [
  'items',
  'itemTags',
  'tags',
  'itemPeople',
  'people',
  'albums',
  'albumItems',
  'editOperations',
  'editChanges',
];
const CURATED_SQL =
  /\b(insert\s+into|update|delete\s+from)\s+(items|item_tags|tags|item_people|people|albums|album_items|edit_operations|edit_changes)\b/i;

describe('analysis never writes curated data', () => {
  it('names no curated table for writing', async () => {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const src = await readFile(path.join(dir, f), 'utf8');
      const schemaImport = src.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/db\/schema\.ts'/);
      const names = (schemaImport?.[1] ?? '').split(',').map((n) => n.trim());
      for (const name of CURATED_SCHEMA) expect(names, `${f} imports ${name}`).not.toContain(name);
      expect(src, `${f} writes a curated table`).not.toMatch(CURATED_SQL);
    }
  });
});
