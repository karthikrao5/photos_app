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
  /**
   * The originals folder (ADR-0014): photos already on the server, indexed in place, and with
   * ORIGINALS_STORE=folder, uploaded originals under PHOTOS_UPLOADS_DIR. The app never changes
   * a file there; it only adds uploads (D14.2).
   */
  PHOTOS_SOURCE_DIR: z.string().min(1).default('/photos'),
  /**
   * Where uploaded originals are kept (D14.1): `folder` (the uploads folder in the originals
   * folder) or `s3` (the main bucket). Generated images and backups are always in object
   * storage (D14.3).
   */
  ORIGINALS_STORE: z.enum(['folder', 's3']).default('s3'),
  /** The uploads folder's name inside the originals folder, with a folder per library. */
  PHOTOS_UPLOADS_DIR: z
    .string()
    .min(1)
    .regex(/^[^/\\.][^/\\]*$/, 'a single folder name, not hidden')
    .default('Uploads'),
  /** The photos folder's path on the host, for the Empty trash export (D4.6). Optional. */
  PHOTOS_DIR_HOST: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /**
   * Object storage (ADR-0012, D12.5): everything the app keeps that isn't in the database.
   * Any S3-compatible service; the endpoint is empty for AWS itself. Nothing goes on server disk.
   */
  S3_ENDPOINT: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(1).default('photos'),
  S3_ACCESS_KEY_ID: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  S3_SECRET_ACCESS_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** Path-style addressing (bucket in the path), which most self-hosted stores need. */
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  /** Database backups go to a separate bucket (D12.7); the rest defaults to the main settings. */
  BACKUP_S3_BUCKET: z.string().min(1).default('photos-backups'),
  BACKUP_S3_ENDPOINT: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  BACKUP_S3_REGION: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  BACKUP_S3_ACCESS_KEY_ID: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  BACKUP_S3_SECRET_ACCESS_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  BACKUP_S3_FORCE_PATH_STYLE: z
    .string()
    .optional()
    .transform((v) => (v ? ['true', '1', 'yes', 'on'].includes(v.toLowerCase()) : undefined)),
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
  /**
   * The analysis model service (ADR-0015, D15.1): any OpenAI-compatible chat-completions
   * endpoint with a vision model. Unset means no model service: nothing is analyzed.
   */
  ANALYSIS_BASE_URL: z
    .string()
    .optional()
    .transform((v) => (v ? v.replace(/\/+$/, '') : undefined))
    .pipe(z.url().optional()),
  ANALYSIS_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  ANALYSIS_MODEL: z.string().default(''),
  /** Shown in each library's Settings: whether photos leave the installation (D15.1). */
  ANALYSIS_HOSTING: z.enum(['self-hosted', 'hosted']).default('self-hosted'),
  /** Parallel model requests per worker. */
  ANALYSIS_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  ANALYSIS_TIMEOUT_MS: z.coerce.number().int().min(1000).default(120_000),
  /** A new library's analyses per month when approved (D15.5); empty means unlimited. */
  DEFAULT_ANALYSIS_ALLOWANCE: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().min(0).optional(),
  ),
  /**
   * Where the CLIP model files are (ADR-0016, D16.4): models/clip, bundled in the image;
   * `pnpm --filter @photos/api models:fetch` for development.
   */
  MODELS_DIR: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** Image embeddings made at once by each worker (CPU-bound). */
  EMBED_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  /** Photos scanned for faces at once, per worker (ADR-0016, D16.1). */
  FACE_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  /**
   * Where the GeoNames place files are (ADR-0016, D16.3). Defaults to ./geonames: baked into
   * the API image; `pnpm --filter @photos/api places:fetch` for development.
   */
  PLACES_DIR: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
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
  BACKUP_SCHEDULE: z.string().min(1).default('0 3 * * *'),
  /**
   * How uploaded originals are protected (ADR-0012, D12.7; ADR-0014, D14.5): `versioning` on the
   * main bucket (checked after each backup and hourly; s3 only), `copy` to the backup bucket
   * after each database backup, or `external` (replication the operator runs elsewhere; not
   * verified by the app). Defaults to `versioning` with s3 and `copy` with folder.
   */
  ORIGINALS_PROTECTION: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['versioning', 'copy', 'external']).optional(),
  ),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).default(14),
  /** Timezone for the backup schedule. */
  TZ: z.string().default('UTC'),
  /** Folder holding pg_dump / pg_restore; empty means use PATH. */
  PG_BIN_DIR: z.string().default(''),
  /** Parallel file hashing during scans and thumbnail generation. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
});

type ParsedEnv = z.infer<typeof Env>;
export type Config = Omit<ParsedEnv, 'ORIGINALS_PROTECTION'> & {
  ORIGINALS_PROTECTION: 'versioning' | 'copy' | 'external';
};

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

export interface S3Settings {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
}

/** The main bucket: originals, generated images and upload staging. */
export function storageSettings(c: Config): S3Settings {
  return {
    endpoint: c.S3_ENDPOINT,
    region: c.S3_REGION,
    bucket: c.S3_BUCKET,
    accessKeyId: c.S3_ACCESS_KEY_ID,
    secretAccessKey: c.S3_SECRET_ACCESS_KEY,
    forcePathStyle: c.S3_FORCE_PATH_STYLE,
  };
}

/** The backup bucket; unset settings fall back to the main ones (D12.7). */
export function backupStorageSettings(c: Config): S3Settings {
  return {
    endpoint: c.BACKUP_S3_ENDPOINT ?? c.S3_ENDPOINT,
    region: c.BACKUP_S3_REGION ?? c.S3_REGION,
    bucket: c.BACKUP_S3_BUCKET,
    accessKeyId: c.BACKUP_S3_ACCESS_KEY_ID ?? c.S3_ACCESS_KEY_ID,
    secretAccessKey: c.BACKUP_S3_SECRET_ACCESS_KEY ?? c.S3_SECRET_ACCESS_KEY,
    forcePathStyle: c.BACKUP_S3_FORCE_PATH_STYLE ?? c.S3_FORCE_PATH_STYLE,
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
  const c = parsed.data;
  const protection =
    c.ORIGINALS_PROTECTION ?? (c.ORIGINALS_STORE === 'folder' ? 'copy' : 'versioning');
  if (c.ANALYSIS_BASE_URL && !c.ANALYSIS_MODEL) {
    throw new Error(
      'Invalid configuration:\nANALYSIS_MODEL is required with ANALYSIS_BASE_URL (ADR-0015, D15.1).',
    );
  }
  if (c.ORIGINALS_STORE === 'folder' && protection === 'versioning') {
    throw new Error(
      'Invalid configuration:\nORIGINALS_PROTECTION=versioning needs ORIGINALS_STORE=s3: originals in the folder are protected with copy or external (ADR-0014, D14.5).',
    );
  }
  return { ...c, ORIGINALS_PROTECTION: protection };
}
