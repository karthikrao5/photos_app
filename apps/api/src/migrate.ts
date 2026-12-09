import { migrate } from 'drizzle-orm/node-postgres/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';

// Runs as a one-shot container (compose `migrate` service, or a k8s Job / init container)
// so the API and worker never race each other on schema changes.
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = process.env.MIGRATIONS_DIR ?? path.resolve(here, '../drizzle');

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
try {
  await migrate(db, { migrationsFolder });
  console.log(`Migrations applied from ${migrationsFolder}`);
} finally {
  await pool.end();
}
