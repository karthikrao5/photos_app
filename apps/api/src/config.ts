import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  APP_VERSION: z.string().default('dev'),
  DATABASE_URL: z.url(),
  /** The owner's originals. Mounted read-only; the app never writes here (ADR-0002, D2.1). */
  PHOTOS_SOURCE_DIR: z.string().min(1).default('/photos'),
  /** The photos folder's path on the host, for the Empty trash export (D4.6). Optional. */
  PHOTOS_DIR_HOST: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** App-owned storage for generated data (thumbnails, previews, caches). Disposable (ADR-0007, D7.2). */
  DATA_DIR: z.string().min(1).default('/data'),
  /** How the owner signs in (ADR-0009). 'oidc' will be added for external identity providers. */
  AUTH_METHOD: z.enum(['password']).default('password'),
  /**
   * Share invites and viewer pages (ADR-0009 D9.3–D9.5, Proposed). Off by default: while off,
   * /s pages and /api/public routes return 404.
   */
  SHARING_ENABLED: z.stringbool().default(false),
  /**
   * Which proxies to trust for X-Forwarded-For/-Proto (client IP for rate limits, https for
   * secure cookies). Defaults to private networks, where Caddy / an Ingress controller run.
   */
  TRUST_PROXY: z.string().default('loopback,linklocal,uniquelocal'),
  /** When set, first-run setup requires this token (closes the window before a password exists). */
  SETUP_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** Backups (ADR-0007, D7.1): a folder separate from the database's own storage. */
  BACKUP_DIR: z.string().min(1).default('/backups'),
  BACKUP_SCHEDULE: z.string().min(1).default('0 3 * * *'),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).default(14),
  /** Timezone for the backup schedule. */
  TZ: z.string().default('UTC'),
  /** Folder holding pg_dump / pg_restore; empty means use PATH. */
  PG_BIN_DIR: z.string().default(''),
  /** Parallel file hashing during scans and thumbnail generation. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
