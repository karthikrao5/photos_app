import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { MIGRATIONS_DIR, runMigrations } from './db/migrations.ts';

// Runs as a one-shot container (compose `migrate` service, or a k8s Job / init container)
// so the API and worker never race each other on schema changes.
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
try {
  await runMigrations(db);
  console.log(`Migrations applied from ${MIGRATIONS_DIR}`);
} finally {
  await pool.end();
}
