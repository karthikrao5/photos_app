import { z } from 'zod';
export const DatePrecision = z.enum(['exact', 'day', 'month', 'season', 'year', 'decade']);

/** What the owner enters for a date (D3.3). Approximate dates are displayed as entered. */
export const DateInput = z.discriminatedUnion('precision', [
  z.object({
    precision: z.literal('exact'),
    local: z.string().min(10).max(30),
    label: z.string().max(100).optional(),
  }),
  z.object({
    precision: z.literal('day'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    label: z.string().max(100).optional(),
  }),
  z.object({
    precision: z.literal('month'),
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    label: z.string().max(100).optional(),
  }),
  z.object({
    precision: z.literal('season'),
    year: z.number().int(),
    season: z.enum(['spring', 'summer', 'autumn', 'winter']),
    label: z.string().max(100).optional(),
  }),
  z.object({
    precision: z.literal('year'),
    year: z.number().int(),
    label: z.string().max(100).optional(),
  }),
  z.object({
    precision: z.literal('decade'),
    year: z.number().int(),
    label: z.string().max(100).optional(),
  }),
]);
export type DateInput = z.infer<typeof DateInput>;

export const LocationValue = z.object({
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  place: z.string().max(300).nullable(),
});
export type LocationValue = z.infer<typeof LocationValue>;

export const RevertableField = z.enum(['date', 'timeZone', 'location']);
const Names = z.array(z.string().max(100)).max(50);

/** One edit: any combination of changes, applied as a single operation (D3.4). */
export const EditRequest = z.object({
  set: z
    .object({
      title: z.string().max(500).nullable().optional(),
      caption: z.string().max(10_000).nullable().optional(),
      favorite: z.boolean().optional(),
      rejected: z.boolean().optional(),
      date: DateInput.nullable().optional(),
      timeZone: z.string().max(64).nullable().optional(),
      location: LocationValue.nullable().optional(),
    })
    .optional(),
  revert: z.array(RevertableField).max(3).optional(),
  addTags: Names.optional(),
  removeTags: Names.optional(),
  addPeople: Names.optional(),
  removePeople: Names.optional(),
  shiftMinutes: z.number().int().optional(),
  markReviewed: z.boolean().optional(),
  trash: z.boolean().optional(),
  addToAlbum: z.uuid().optional(),
  removeFromAlbum: z.uuid().optional(),
  moveInAlbum: z
    .object({ albumId: z.uuid(), itemId: z.uuid(), afterItemId: z.uuid().nullable() })
    .optional(),
});
export type EditRequest = z.infer<typeof EditRequest>;

/** Explicit ids, or "everything in this list except these" (D4.3), resolved on the server. */
/** A list of items: the timeline, Inbox, Trash, an album or a folder. */
export const ListQuery = z.union([
  z.object({ view: z.enum(['timeline', 'inbox', 'trash']), showRejected: z.boolean().optional() }),
  z.object({ view: z.literal('album'), albumId: z.uuid(), showRejected: z.boolean().optional() }),
  z.object({ view: z.literal('folder'), folderId: z.uuid(), showRejected: z.boolean().optional() }),
  /** Search results (D5.4), in timeline order. */
  z.object({
    view: z.literal('search'),
    q: z.string().max(2000),
    showRejected: z.boolean().optional(),
  }),
]);
export type ListQuery = z.infer<typeof ListQuery>;

export const Selection = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(100_000) }),
  z.object({ query: ListQuery, exclude: z.array(z.uuid()).max(100_000).optional() }),
]);
export type Selection = z.infer<typeof Selection>;
export const BulkEditRequest = EditRequest.extend({ selection: Selection });
export type BulkEditRequest = z.infer<typeof BulkEditRequest>;

export const Operation = z.object({
  id: z.string(),
  kind: z.string(),
  summary: z.string(),
  itemCount: z.number(),
  createdAt: z.iso.datetime(),
  undoOf: z.string().nullable(),
  undoable: z.boolean(),
  undone: z.boolean(),
  /**
   * Who made it, in history lists (ADR-0013, D13.1): a name or email, or null for someone who
   * is no longer a member.
   */
  by: z.string().nullable().optional(),
});
export type Operation = z.infer<typeof Operation>;

export const EditResult = z.object({
  operation: Operation.nullable(),
  affected: z.number(),
  skipped: z.number(),
});
export type EditResult = z.infer<typeof EditResult>;

export const UndoConflictResponse = z.object({
  error: z.string(),
  message: z.string(),
  conflicts: z
    .array(
      z.object({
        itemId: z.string(),
        field: z.string(),
        operationId: z.string(),
        summary: z.string(),
      }),
    )
    .optional(),
});

export const RecentEditsResponse = z.object({ operations: z.array(Operation) });

export const HistoryChange = z.object({
  field: z.string(),
  /** Tag or person name for membership changes. */
  label: z.string().nullable(),
  old: z.unknown(),
  new: z.unknown(),
});
export const ItemHistoryResponse = z.object({
  edits: z.array(z.object({ operation: Operation, changes: z.array(HistoryChange) })),
});
export type ItemHistoryResponse = z.infer<typeof ItemHistoryResponse>;

export const NameSuggestions = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      count: z.number(),
      /** A suggested tag from photo analysis, not (yet) a curated one (ADR-0015, D15.3). */
      suggested: z.boolean().optional(),
    }),
  ),
});

export const CuratedDate = z.object({
  precision: DatePrecision,
  local: z.string(),
  end: z.string(),
  label: z.string().nullable(),
});
export type CuratedDate = z.infer<typeof CuratedDate>;

export const CuratedValues = z.object({
  title: z.string().nullable(),
  caption: z.string().nullable(),
  favorite: z.boolean(),
  rejected: z.boolean(),
  tags: z.array(z.object({ id: z.string(), name: z.string() })),
  people: z.array(z.object({ id: z.string(), name: z.string() })),
  date: CuratedDate.nullable(),
  timeZone: z.string().nullable(),
  location: LocationValue.nullable(),
});
export type CuratedValues = z.infer<typeof CuratedValues>;

export const LibrarySettings = z.object({
  defaultTimeZone: z.string(),
  hemisphere: z.enum(['north', 'south']),
});
export type LibrarySettings = z.infer<typeof LibrarySettings>;
export const LibrarySettingsPatch = LibrarySettings.partial();
