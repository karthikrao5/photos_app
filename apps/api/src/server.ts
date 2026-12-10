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
import { createInviteService, findInviteByCode } from './sharing/invites.ts';
import { createLibrariesService } from './library/libraries.ts';
import { libraryDataDir, libraryJob } from './jobs/library-jobs.ts';
import { scopedDb, withLibrary } from './db/scope.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { createSystemChecks } from './system/checks.ts';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const boss = await startBoss(config.DATABASE_URL, 'api');

// Installation-level data (sessions, the owner, backups, libraries) uses the pool directly.
// Library data goes through `lib`, which always means the current library's scoped
// connection (src/db/scope.ts); using it outside a library scope throws.
const lib = scopedDb();
const sessions = createSessionStore(db);
const libraries = createLibrariesService(db);
const dataDirFor = () => libraryDataDir(config.DATA_DIR);
const browse = createBrowseApi(
  lib,
  createSource(config.PHOTOS_SOURCE_DIR),
  dataDirFor,
  async () => (await getSettings(lib, config.TZ)).defaultTimeZone,
);
const invites = createInviteService(lib);

const app = await buildApp({
  inLibrary: (libraryId, fn) => withLibrary(pool, libraryId, null, fn),
  libraries,
  config,
  checks: createSystemChecks(db),
  auth: {
    sessions,
    loginMethod: createLoginMethod(config, {
      owner: createOwnerStore(db, () => libraries.ensureFirst()),
      setupToken: config.SETUP_TOKEN,
    }),
  },
  backups: createBackupApi(db, boss, config),
  library: createLibraryApi(lib, boss, dataDirFor),
  browse,
  curation: createCurationApi(lib, config.TZ),
  organize: {
    albums: createAlbumsService(lib, {
      reindexAlbum: (albumId) => boss.send(Queues.searchReindex, libraryJob({ albumId })),
    }),
    folders: createFoldersService(lib),
  },
  maintenance: { missing: createMissingService(lib), duplicates: createDuplicatesService(lib) },
  share: {
    invites,
    sessions,
    browse,
    enabled: config.SHARING_ENABLED,
    async redeem(code) {
      const invite = await findInviteByCode(pool, code);
      if (invite) await withLibrary(pool, invite.libraryId, null, () => invites.touch(invite.id));
      return invite;
    },
  },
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
