import { z } from 'zod';
import { CuratedValues, DatePrecision } from './edits.ts';

export { DatePrecision };

export const ScanStatus = z.enum([
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);
export const ScanPhase = z.enum(['check', 'discover', 'hash', 'reconcile', 'done']);

/** A scan of the photos folder (ADR-0002, D2.3) with live progress. */
export const ScanRun = z.object({
  id: z.string(),
  status: ScanStatus,
  phase: ScanPhase,
  pauseRequested: z.boolean(),
  cancelRequested: z.boolean(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
  progress: z.object({
    discovered: z.number(),
    pending: z.number(),
    hashed: z.number(),
    unchanged: z.number(),
    errors: z.number(),
  }),
  /** What the scan changed (D2.4). */
  result: z.object({
    new: z.number(),
    changed: z.number(),
    moved: z.number(),
    reappeared: z.number(),
    duplicate: z.number(),
    missing: z.number(),
  }),
  /** Files that aren't supported still images, counted (D2.6). */
  ignored: z.object({ video: z.number(), raw: z.number(), other: z.number() }),
});
export type ScanRun = z.infer<typeof ScanRun>;

export const CurrentScanResponse = z.object({ scan: ScanRun.nullable() });
export type CurrentScanResponse = z.infer<typeof CurrentScanResponse>;

export const LibraryStats = z.object({
  items: z.number(),
  inbox: z.number(),
  missing: z.number(),
  duplicateFiles: z.number(),
  thumbnails: z.object({ pending: z.number(), ready: z.number(), failed: z.number() }),
});
export type LibraryStats = z.infer<typeof LibraryStats>;

/** One cell in any grid (timeline, inbox, album, folder, search). */
export const GridItem = z.object({
  id: z.string(),
  /** Content hash of the primary file: thumbnails are served by hash (immutable). */
  hash: z.string().nullable(),
  thumbReady: z.boolean(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  localDate: z.string().nullable(),
  sortAt: z.iso.datetime().nullable(),
  precision: DatePrecision.nullable(),
  /** Approximate dates are displayed as entered, e.g. "Summer 1985" (D3.3). */
  label: z.string().nullable(),
  missing: z.boolean(),
  inbox: z.boolean(),
  favorite: z.boolean(),
  rejected: z.boolean(),
  /** In the Trash and on the exported deletion list, waiting to be deleted from the drive. */
  trashEmptied: z.boolean(),
});
export type GridItem = z.infer<typeof GridItem>;

/** Per-day counts for the whole timeline, so the client can lay it out before loading items. */
export const TimelineIndex = z.object({
  days: z.array(z.object({ day: z.string(), count: z.number() })),
  undated: z.number(),
  total: z.number(),
});
export type TimelineIndex = z.infer<typeof TimelineIndex>;

export const ItemsResponse = z.object({ items: z.array(GridItem) });
export type ItemsResponse = z.infer<typeof ItemsResponse>;

export const ItemFile = z.object({
  id: z.string(),
  path: z.string(),
  role: z.enum(['primary', 'duplicate']),
  format: z.enum(['jpeg', 'heic', 'png']),
  size: z.number(),
  missingSince: z.iso.datetime().nullable(),
});

export const ExtractedMetadata = z.object({
  takenLocal: z.string().nullable(),
  takenOffsetMinutes: z.number().nullable(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  lens: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  orientation: z.number().nullable(),
  raw: z.record(z.string(), z.unknown()),
});

export const ItemEvent = z.object({
  kind: z.enum(['added', 'changed', 'moved', 'missing', 'reappeared', 'duplicate']),
  at: z.iso.datetime(),
  details: z.record(z.string(), z.unknown()),
});

/** Everything the viewer's info panel and the detail panel show (D4.4). */
export const ItemDetail = z.object({
  id: z.string(),
  hash: z.string().nullable(),
  previewReady: z.boolean(),
  inbox: z.boolean(),
  missing: z.boolean(),
  reviewedAt: z.iso.datetime().nullable(),
  trashedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** Curated values (D3.2); `effective` merges them with `extracted` (D3.1). */
  curated: CuratedValues,
  effective: z.object({
    /** The zone the local time is in: curated, else camera offset, else the library default. */
    timeZone: z.string(),
    sortAt: z.iso.datetime().nullable(),
    localDate: z.string().nullable(),
    precision: DatePrecision.nullable(),
    label: z.string().nullable(),
    lat: z.number().nullable(),
    lon: z.number().nullable(),
    place: z.string().nullable(),
  }),
  extracted: ExtractedMetadata.nullable(),
  files: z.array(ItemFile),
  events: z.array(ItemEvent),
});
export type ItemDetail = z.infer<typeof ItemDetail>;

export const ListView = z.enum(['timeline', 'inbox', 'trash']);
export const ListQuery = z.object({ view: ListView, showRejected: z.boolean().optional() });
export type ListQuery = z.infer<typeof ListQuery>;

export const ListResponse = z.object({ items: z.array(GridItem), total: z.number() });
export type ListResponse = z.infer<typeof ListResponse>;

export const CountsResponse = z.object({
  inbox: z.number(),
  trash: z.number(),
  rejected: z.number(),
});
export type CountsResponse = z.infer<typeof CountsResponse>;
