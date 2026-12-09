import { z } from 'zod';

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
