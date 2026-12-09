import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderShortcutsDoc } from '../lib/shortcuts-doc';
import { GRID_SHORTCUTS, TRIAGE_SHORTCUTS, VIEWER_SHORTCUTS } from '../lib/shortcuts';

describe('keyboard shortcuts doc', () => {
  it('docs/keyboard-shortcuts.md matches the registry (run docs:shortcuts to update)', () => {
    const file = readFileSync(
      new URL('../../../docs/keyboard-shortcuts.md', import.meta.url),
      'utf8',
    );
    expect(file).toBe(renderShortcutsDoc());
  });

  it('no key is bound twice within a context', () => {
    for (const list of [GRID_SHORTCUTS, VIEWER_SHORTCUTS, TRIAGE_SHORTCUTS]) {
      const keys = list.flatMap((s) => [...s.keys]);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});
