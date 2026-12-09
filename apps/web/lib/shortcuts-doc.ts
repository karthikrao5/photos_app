import {
  GRID_SHORTCUTS,
  POINTER_GESTURES,
  type Shortcut,
  TRIAGE_SHORTCUTS,
  VIEWER_SHORTCUTS,
} from './shortcuts.ts';

/** docs/keyboard-shortcuts.md, generated from the registry (`pnpm --filter @photos/web docs:shortcuts`). */
export function renderShortcutsDoc(): string {
  const table = (rows: readonly Shortcut[]) =>
    [
      '| Keys | Action |',
      '| --- | --- |',
      ...rows.map((s) => `| ${s.display.replace(/\|/g, '\\|')} | ${s.label} |`),
    ].join('\n');
  return `# Keyboard shortcuts

<!-- Generated from apps/web/lib/shortcuts.ts by \`pnpm --filter @photos/web docs:shortcuts\`. Don't edit by hand. -->

Shortcuts are ignored while typing in a text field.

## Photo grids

The timeline, Inbox, Trash, albums, folders and search results (ADR-0004, D4.3).

${table(GRID_SHORTCUTS)}

| Pointer | Action |
| --- | --- |
${POINTER_GESTURES.map((g) => `| ${g.gesture} | ${g.label} |`).join('\n')}

## Viewer

${table(VIEWER_SHORTCUTS)}

## Triage

Full-screen review of the Inbox, an album, a folder or search results, one photo at a time (D4.2). Press ? in triage to see this list.

${table(TRIAGE_SHORTCUTS)}
`;
}
