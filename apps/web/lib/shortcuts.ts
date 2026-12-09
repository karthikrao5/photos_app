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

/** The photo viewer (timeline, lists, albums). */
export const VIEWER_SHORTCUTS = [
  { id: 'prev', keys: ['ArrowLeft'], display: '←', label: 'Previous photo' },
  { id: 'next', keys: ['ArrowRight'], display: '→', label: 'Next photo' },
  { id: 'info', keys: ['i'], display: 'I', label: 'Show or hide details' },
  { id: 'close', keys: ['Escape'], display: 'Esc', label: 'Close' },
] as const satisfies readonly Shortcut[];

export type ViewerAction = (typeof VIEWER_SHORTCUTS)[number]['id'];

export function viewerActionFor(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}) {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return VIEWER_SHORTCUTS.find((s) => (s.keys as readonly string[]).includes(key))?.id ?? null;
}

/**
 * Photo grids: selection and focus (D4.3). Shift with an arrow extends the selection; that and
 * click/Shift-click are listed for help, but only the keys here are matched by handlers.
 */
export const GRID_SHORTCUTS = [
  { id: 'selectAll', keys: ['mod+a'], display: 'Ctrl/⌘ A', label: 'Select everything in the view' },
  { id: 'clear', keys: ['Escape'], display: 'Esc', label: 'Clear the selection' },
  {
    id: 'left',
    keys: ['ArrowLeft'],
    display: '←',
    label: 'Move focus left (Shift extends the selection)',
  },
  {
    id: 'right',
    keys: ['ArrowRight'],
    display: '→',
    label: 'Move focus right (Shift extends the selection)',
  },
  {
    id: 'up',
    keys: ['ArrowUp'],
    display: '↑',
    label: 'Move focus up (Shift extends the selection)',
  },
  {
    id: 'down',
    keys: ['ArrowDown'],
    display: '↓',
    label: 'Move focus down (Shift extends the selection)',
  },
  { id: 'toggle', keys: [' '], display: 'Space', label: 'Select or deselect the focused photo' },
  { id: 'open', keys: ['Enter'], display: 'Enter', label: 'Open the focused photo' },
] as const satisfies readonly Shortcut[];

export type GridAction = (typeof GRID_SHORTCUTS)[number]['id'];

export function gridActionFor(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}) {
  if (e.altKey) return null;
  const mod = e.metaKey || e.ctrlKey;
  const key = (mod ? 'mod+' : '') + (e.key.length === 1 ? e.key.toLowerCase() : e.key);
  return GRID_SHORTCUTS.find((s) => (s.keys as readonly string[]).includes(key))?.id ?? null;
}

/** Pointer gestures, for help only. */
export const POINTER_GESTURES = [
  { gesture: 'Click a photo', label: 'Open it (or select it, once something is selected)' },
  { gesture: 'Click the check mark', label: 'Select or deselect' },
  { gesture: 'Shift-click', label: 'Select a range' },
  { gesture: 'Drag the scrubber', label: 'Jump through the timeline by date' },
] as const;
