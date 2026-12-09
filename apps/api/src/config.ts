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
  /** App-owned storage for generated data (thumbnails, previews, caches). Disposable (ADR-0007, D7.2). */
  DATA_DIR: z.string().min(1).default('/data'),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
