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
 * `source.writable` must be false: originals are mounted read-only (ADR-0002, D2.1).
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
    path: z.string(),
    writable: z.boolean(),
  }),
});
export type SystemStatusResponse = z.infer<typeof SystemStatusResponse>;
