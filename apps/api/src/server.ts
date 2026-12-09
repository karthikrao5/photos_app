import { buildApp } from './app.ts';
import { createLoginMethod } from './auth/index.ts';
import { createOwnerStore } from './auth/owner.ts';
import { createSessionStore } from './auth/sessions.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { createSystemChecks } from './system/checks.ts';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);

const app = await buildApp({
  config,
  checks: createSystemChecks(db),
  auth: {
    sessions: createSessionStore(db),
    loginMethod: createLoginMethod(config, { owner: createOwnerStore(db) }),
  },
  logger: { level: config.LOG_LEVEL },
  trustProxy: config.TRUST_PROXY,
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await pool.end();
  process.exit(0);
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

await app.listen({ host: config.HOST, port: config.PORT });
