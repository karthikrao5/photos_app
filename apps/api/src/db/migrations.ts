import { existsSync } from 'node:fs';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import type { Db } from './client.ts';

/**
 * drizzle/ is at the package root: two levels up from src/db/migrations.ts in dev, one level up
 * from the bundled dist/*.js in the image.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR =
  process.env.MIGRATIONS_DIR ??
  [path.resolve(here, '../drizzle'), path.resolve(here, '../../drizzle')].find((d) =>
    existsSync(path.join(d, 'meta/_journal.json')),
  ) ??
  path.resolve(here, '../drizzle');

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
}
