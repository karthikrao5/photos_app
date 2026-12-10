import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  APP_VERSION: z.string().default('dev'),
  /**
   * The API and worker's connection: a role that owns no tables and can't bypass row-level
   * security (ADR-0010, D10.5; src/db/roles.ts).
   */
  DATABASE_URL: z.url(),
  /**
   * The table owner's connection, for migrations, server commands and backups. Required by the
   * migrate step, the worker and the CLI; the API never uses it.
   */
  DATABASE_ADMIN_URL: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** When set, the migrate step creates or updates DATABASE_URL's role with this password. */
  APP_DB_PASSWORD: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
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

/** The owner connection, for the processes that need it. */
export function adminDatabaseUrl(config: Pick<Config, 'DATABASE_ADMIN_URL'>): string {
  if (!config.DATABASE_ADMIN_URL) {
    throw new Error('DATABASE_ADMIN_URL is not set: the table owner connection is required here.');
  }
  return config.DATABASE_ADMIN_URL;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
