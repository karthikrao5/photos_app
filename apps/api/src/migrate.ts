import { adminDatabaseUrl, loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { MIGRATIONS_DIR, runMigrations } from './db/migrations.ts';
import { ensureAppRole, roleFromUrl } from './db/roles.ts';
import { loadPlaces, placesDir } from './library/places.ts';

// Runs as a one-shot container (compose `migrate` service, or a k8s Job / init container)
// so the API and worker never race each other on schema changes. Connects as the table owner,
// then makes sure the app's own role exists and has the grants it needs.
const config = loadConfig();
const { db, pool } = createDb(adminDatabaseUrl(config));
try {
  await runMigrations(db);
  console.log(`Migrations applied from ${MIGRATIONS_DIR}`);
  const role = roleFromUrl(config.DATABASE_URL);
  if (role === roleFromUrl(adminDatabaseUrl(config))) {
    throw new Error(
      'DATABASE_URL and DATABASE_ADMIN_URL use the same role: the app must connect as its own role.',
    );
  }
  await ensureAppRole(db, { role, password: config.APP_DB_PASSWORD });
  console.log(`App role "${role}" ready`);
  // Place names (ADR-0016, D16.3): loaded once per version of the files.
  const dir = placesDir(config.PLACES_DIR);
  const places = await loadPlaces(db, dir);
  console.log(
    places.sha256
      ? `Places: ${places.count.toLocaleString()} ${places.loaded ? 'loaded' : 'already loaded'}`
      : `Places: no place files in ${dir}; photos get no place names`,
  );
} finally {
  await pool.end();
}
