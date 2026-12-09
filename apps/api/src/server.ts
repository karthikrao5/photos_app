import { Queues } from './jobs/queues.ts';
import { buildApp } from './app.ts';
import { createBackupApi } from './backups/api.ts';
import { startBoss } from './jobs/client.ts';
import { createLibraryApi } from './library/api.ts';
import { createAlbumsService, createFoldersService } from './library/albums.ts';
import { createDuplicatesService, createMissingService } from './library/missing.ts';
import { createBrowseApi } from './library/browse.ts';
import { createCurationApi } from './library/curation.ts';
import { getSettings } from './library/settings.ts';
import { createSource } from './library/source.ts';
import { createLoginMethod } from './auth/index.ts';
import { createOwnerStore } from './auth/owner.ts';
import { createSessionStore } from './auth/sessions.ts';
import { createInviteService } from './sharing/invites.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { createSystemChecks } from './system/checks.ts';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const boss = await startBoss(config.DATABASE_URL, 'api');

const sessions = createSessionStore(db);
const browse = createBrowseApi(
  db,
  createSource(config.PHOTOS_SOURCE_DIR),
  config.DATA_DIR,
  async () => (await getSettings(db, config.TZ)).defaultTimeZone,
);

const app = await buildApp({
  config,
  checks: createSystemChecks(db),
  auth: {
    sessions,
    loginMethod: createLoginMethod(config, {
      owner: createOwnerStore(db),
      setupToken: config.SETUP_TOKEN,
    }),
  },
  backups: createBackupApi(db, boss, config),
  library: createLibraryApi(db, boss, config.DATA_DIR),
  browse,
  curation: createCurationApi(db, config.TZ),
  organize: {
    albums: createAlbumsService(db, {
      reindexAlbum: (albumId) => boss.send(Queues.searchReindex, { albumId }),
    }),
    folders: createFoldersService(db),
  },
  maintenance: { missing: createMissingService(db), duplicates: createDuplicatesService(db) },
  share: { invites: createInviteService(db), sessions, browse, enabled: config.SHARING_ENABLED },
  photosDirHost: config.PHOTOS_DIR_HOST,
  logger: { level: config.LOG_LEVEL },
  trustProxy: config.TRUST_PROXY,
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await boss.stop({ graceful: true });
  await pool.end();
  process.exit(0);
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

await app.listen({ host: config.HOST, port: config.PORT });
