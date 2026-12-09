/**
 * Keyboard shortcuts, in one registry so help screens and handlers can't drift apart (D4.2).
 * `keys` are KeyboardEvent.key values (lower-cased letters).
 */
export interface Shortcut {
  id: string;
  keys: string[];
  label: string;
  /** How the keys are shown in help. */
  display: string;
}

export const TRIAGE_SHORTCUTS = [
  { id: 'prev', keys: ['ArrowLeft', 'j'], display: '← / J', label: 'Previous' },
  { id: 'next', keys: ['ArrowRight', 'k'], display: '→ / K', label: 'Next' },
  { id: 'favorite', keys: ['f'], display: 'F', label: 'Favorite' },
  { id: 'reject', keys: ['x'], display: 'X', label: 'Reject' },
  { id: 'tag', keys: ['t'], display: 'T', label: 'Add tag' },
  { id: 'person', keys: ['p'], display: 'P', label: 'Add person' },
  { id: 'album', keys: ['a'], display: 'A', label: 'Add to album' },
  { id: 'caption', keys: ['c'], display: 'C', label: 'Edit caption' },
  { id: 'reviewed', keys: [' '], display: 'Space', label: 'Mark reviewed and go to the next' },
  { id: 'undo', keys: ['u'], display: 'U', label: 'Undo the last action' },
  { id: 'help', keys: ['?'], display: '?', label: 'Show shortcuts' },
  { id: 'exit', keys: ['Escape'], display: 'Esc', label: 'Exit' },
] as const satisfies readonly Shortcut[];

export type TriageAction = (typeof TRIAGE_SHORTCUTS)[number]['id'];

export function actionFor(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): TriageAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return TRIAGE_SHORTCUTS.find((s) => (s.keys as readonly string[]).includes(key))?.id ?? null;
}
