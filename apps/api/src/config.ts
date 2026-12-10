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
  /**
   * The identity provider every account signs in through (ADR-0011, D11.1): any OpenID Connect
   * provider. Required by the API; the worker, migrate step and server commands don't use it.
   */
  OIDC_ISSUER: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  OIDC_CLIENT_ID: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  OIDC_CLIENT_SECRET: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  OIDC_SCOPES: z.string().default('openid profile email'),
  /** Added to the provider's sign-in URL for "Create account" (Auth0: screen_hint=signup). */
  OIDC_SIGNUP_PARAMS: z.string().default('screen_hint=signup'),
  /**
   * The address browsers use, e.g. https://photos.example.com. The provider sends people back
   * to `${PUBLIC_URL}/api/auth/callback`. Required by the API.
   */
  PUBLIC_URL: z
    .string()
    .optional()
    .transform((v) => (v ? v.replace(/\/+$/, '') : undefined)),
  /** A new library's quota when approved (ADR-0010, D10.4): e.g. 200GB. Empty means unlimited. */
  DEFAULT_LIBRARY_QUOTA: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const bytes = parseSize(v);
      if (bytes === null) {
        ctx.addIssue({ code: 'custom', message: 'expected a size such as 200GB, or empty' });
        return z.NEVER;
      }
      return bytes;
    }),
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

const UNITS: Record<string, number> = {
  B: 1,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  KIB: 2 ** 10,
  MIB: 2 ** 20,
  GIB: 2 ** 30,
  TIB: 2 ** 40,
};

/** `200GB`, `1.5 TB`, `512MiB` or a number of bytes → bytes; null if it isn't a size. */
export function parseSize(value: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(value);
  if (!m) return null;
  const unit = UNITS[(m[2] || 'B').toUpperCase()];
  if (!unit) return null;
  return Math.round(Number(m[1]) * unit);
}

/** The sign-in settings, for the process that serves sign-in (the API). */
export function signInSettings(config: Config) {
  const missing = (
    ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'PUBLIC_URL'] as const
  ).filter((k) => !config[k]);
  if (missing.length) {
    throw new Error(
      `Sign-in isn't configured: set ${missing.join(', ')} (see the README, "Sign-in").`,
    );
  }
  return {
    issuer: config.OIDC_ISSUER!,
    clientId: config.OIDC_CLIENT_ID!,
    clientSecret: config.OIDC_CLIENT_SECRET!,
    publicUrl: config.PUBLIC_URL!,
  };
}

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
