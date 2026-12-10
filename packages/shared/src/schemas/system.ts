import { z } from 'zod';

/** Liveness: the process is up. Never touches dependencies. */
export const HealthResponse = z.object({
  status: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const CheckStatus = z.enum(['ok', 'degraded', 'error']);
export type CheckStatus = z.infer<typeof CheckStatus>;

/**
 * Readiness and deployment sanity checks, shown on the owner's status page.
 * `source.writable` must be true when uploads go to the originals folder (ADR-0014, D14.2), and
 * false otherwise: then nothing writes there.
 */
export const SystemStatusResponse = z.object({
  status: CheckStatus,
  version: z.string(),
  database: z.object({
    status: CheckStatus,
    latencyMs: z.number().nullable(),
    error: z.string().optional(),
  }),
  worker: z.object({
    status: CheckStatus,
    lastHeartbeatAt: z.iso.datetime().nullable(),
  }),
  source: z.object({
    status: CheckStatus,
    path: z.string(),
    readable: z.boolean(),
    writable: z.boolean(),
  }),
  storage: z.object({
    status: CheckStatus,
    buckets: z.array(z.object({ name: z.string(), reachable: z.boolean() })),
  }),
  backup: z.object({
    status: CheckStatus,
    state: z.enum(['ok', 'never', 'overdue', 'failing']),
    lastSuccessAt: z.iso.datetime().nullable(),
  }),
});
export type SystemStatusResponse = z.infer<typeof SystemStatusResponse>;

/**
 * Backup health (ADR-0007, D7.1). Anything but 'ok' is flagged on every owner page.
 * - never: no backup has completed yet
 * - overdue: no successful backup within ~a day
 * - failing: the most recent attempt failed
 */
export const BackupState = z.enum(['ok', 'never', 'overdue', 'failing']);
export type BackupState = z.infer<typeof BackupState>;

export const BackupRun = z.object({
  id: z.string(),
  status: z.enum(['running', 'succeeded', 'failed']),
  trigger: z.enum(['scheduled', 'manual', 'initial']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  fileName: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  sha256: z.string().nullable(),
  error: z.string().nullable(),
  pruned: z.boolean(),
});
export type BackupRun = z.infer<typeof BackupRun>;

export const BackupSummary = z.object({
  state: BackupState,
  lastSuccessAt: z.iso.datetime().nullable(),
  running: z.boolean(),
  schedule: z.string(),
  retentionDays: z.number(),
});
export type BackupSummary = z.infer<typeof BackupSummary>;

export const BackupsResponse = BackupSummary.extend({ runs: z.array(BackupRun) });
export type BackupsResponse = z.infer<typeof BackupsResponse>;
