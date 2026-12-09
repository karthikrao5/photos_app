// Writes docs/keyboard-shortcuts.md from the shortcut registry. Run with Node 24 (type stripping).
import { writeFileSync } from 'node:fs';
import { renderShortcutsDoc } from '../lib/shortcuts-doc.ts';

const out = new URL('../../../docs/keyboard-shortcuts.md', import.meta.url);
writeFileSync(out, renderShortcutsDoc());
console.log(`wrote ${out.pathname}`);
