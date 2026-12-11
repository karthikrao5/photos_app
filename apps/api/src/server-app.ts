import { Queues } from './jobs/queues.ts';
import { createTextEmbedder, modelsDir } from './similarity/clip.ts';
import { similarityProgress } from './similarity/embed.ts';
import { buildApp } from './app.ts';
import type { PgBoss } from 'pg-boss';
import type pg from 'pg';
import type { FastifyServerOptions } from 'fastify';
import type { Db } from './db/client.ts';
import type { Config } from './config.ts';
import type { Oidc } from './auth/oidc.ts';
import { createLibraryApi } from './library/api.ts';
import { createAlbumsService, createFoldersService } from './library/albums.ts';
import { createDuplicatesService, createMissingService } from './library/missing.ts';
import { createBrowseApi } from './library/browse.ts';
import { createCurationApi } from './library/curation.ts';
import { acceptSuggestedTag, setSuggestionHidden } from './library/suggestions.ts';
import { getSettings } from './library/settings.ts';
import { createOriginals } from './library/originals.ts';
import { createBlobStore, keys } from './storage/blob-store.ts';
import { originalStoreFor } from './storage/originals-config.ts';
import { createModelClient } from './analysis/model-client.ts';
import { interpretSentence } from './analysis/interpret.ts';
import {
  createFaceActions,
  faceBox,
  faceProgress,
  peopleView,
  setFacesEnabled,
} from './faces/faces.ts';
import { cropFace } from './faces/crop.ts';
import { analysisProgress, setAnalysisEnabled, startReanalysis } from './analysis/analyze.ts';
import { sql } from 'drizzle-orm';
import { createHmac } from 'node:crypto';
import { createAccountStore } from './auth/accounts.ts';
import { createOidc, parseParams } from './auth/oidc.ts';
import { createSessionStore } from './auth/sessions.ts';
import { createMembersService, redeemLibraryInvite } from './library/members.ts';
import { createInviteService, findInviteByCode } from './sharing/invites.ts';
import { createLibrariesService } from './library/libraries.ts';
import { libraryJob } from './jobs/library-jobs.ts';
import { currentLibraryId, scopedDb, withAccount, withLibrary } from './db/scope.ts';
import { signInSettings, storageSettings } from './config.ts';
import { createSystemChecks, WORKER_STALE_AFTER_MS } from './system/checks.ts';
import { createDevicePasswordService, verifyDevicePassword } from './devices/device-passwords.ts';

/**
 * The API as it runs (src/server.ts): every service wired to the database, object storage and
 * job queue. The cross-library audit (test/db/audit.test.ts) builds the same app, so it tests
 * the real wiring.
 */
export async function buildServerApp(
  config: Config,
  { db, pool, boss }: { db: Db; pool: pg.Pool; boss: Pick<PgBoss, 'send' | 'insert'> },
  overrides: { oidc?: Oidc; logger?: FastifyServerOptions['logger'] } = {},
) {
  const signIn = signInSettings(config);
  // Installation-level data (sessions, identities) uses the pool directly. Everything else goes
  // through `lib`, which always means the current request's scoped connection (src/db/scope.ts):
  // an account's, or a library's. Using it outside a scope throws.
  const lib = scopedDb();
  const sessions = createSessionStore(db);
  const accounts = createAccountStore(pool, db);
  const libraries = createLibrariesService(lib);
  const checks = createSystemChecks(db);
  const blob = createBlobStore(storageSettings(config));
  const store = originalStoreFor(config, blob);
  const model = createModelClient(config);
  const curation = createCurationApi(lib, config.TZ);
  const originals = createOriginals(
    lib,
    store,
    config.PHOTOS_SOURCE_DIR,
    config.PHOTOS_UPLOADS_DIR,
  );
  const browse = createBrowseApi(
    lib,
    originals,
    blob,
    async () => (await getSettings(lib, config.TZ)).defaultTimeZone,
    createTextEmbedder(modelsDir(config.MODELS_DIR)),
  );
  const invites = createInviteService(lib);
  const enqueueUpload = async (uploadId: string) =>
    void (await boss.send(Queues.ingestUpload, libraryJob({ uploadId })));

  return buildApp({
    inLibrary: (libraryId, accountId, fn) => withLibrary(pool, libraryId, accountId, fn),
    libraries,
    async libraryHealth(role) {
      const [folder, beat, counts] = await Promise.all([
        originals.folder(),
        checks.workerHeartbeat(),
        lib
          .execute<{ failed: number; used: number; quota: number | null }>(
            sql`select (select count(*)::int from uploads where status = 'failed') as failed,
                  l.used_bytes::float8 as used, l.quota_bytes::float8 as quota
                from libraries l where l.id = current_setting('app.library_id')::uuid`,
          )
          .then((r) => r.rows[0]),
      ]);
      const running = beat !== null && Date.now() - beat.getTime() <= WORKER_STALE_AFTER_MS;
      return {
        folderReadable: folder ? await folder.source.isAvailable() : null,
        processing: running ? 'ok' : 'stopped',
        workerLastSeenAt: beat?.toISOString() ?? null,
        uploadsFailed: counts?.failed ?? 0,
        usage:
          role === 'viewer'
            ? null
            : { usedBytes: counts?.used ?? 0, quotaBytes: counts?.quota ?? null },
      };
    },
    config,
    checks,
    auth: {
      sessions,
      accounts,
      oidc:
        overrides.oidc ??
        createOidc({
          issuer: signIn.issuer,
          clientId: signIn.clientId,
          clientSecret: signIn.clientSecret,
          redirectUri: `${signIn.publicUrl}/api/auth/callback`,
          postLogoutRedirectUri: `${signIn.publicUrl}/`,
          scopes: config.OIDC_SCOPES,
          signupParams: parseParams(config.OIDC_SIGNUP_PARAMS),
        }),
      // The sign-in flow cookie is signed with a key derived from the client secret, which only
      // this server knows: no extra secret to configure.
      cookieSecret: createHmac('sha256', signIn.clientSecret)
        .update('photos signin-flow cookie')
        .digest('base64url'),
      publicUrl: signIn.publicUrl,
      inAccount: (accountId, fn) => withAccount(pool, accountId, fn),
    },
    library: createLibraryApi(lib, boss, blob),
    uploads: { db: lib, store, enqueue: enqueueUpload },
    analysis: {
      service: model ? { hosting: model.hosting, model: model.model } : null,
      progress: () => analysisProgress(lib),
      setEnabled: (enabled) => setAnalysisEnabled(lib, boss, enabled),
      reanalyze: () => startReanalysis(lib, boss),
      similarity: () => similarityProgress(lib),
      interpret: (text) =>
        interpretSentence(
          {
            db: lib,
            client: model,
            timeZone: async () => (await getSettings(lib, config.TZ)).defaultTimeZone,
          },
          text,
        ),
    },
    faces: {
      progress: () => faceProgress(lib),
      setEnabled: (enabled) => setFacesEnabled(lib, boss, enabled),
      people: (opts) => peopleView(lib, opts),
      actions: createFaceActions(lib),
      crop: async (faceId) => {
        const f = await faceBox(lib, faceId);
        if (!f) return null;
        const preview = await blob.getBuffer(keys.derived(currentLibraryId(), f.hash, 'preview'));
        return cropFace(preview, f);
      },
    },
    browse,
    curation,
    suggestions: {
      accept: (selection, tag) => acceptSuggestedTag(lib, curation.edits, selection, tag),
      setHidden: (hash, tag, hidden) => setSuggestionHidden(lib, hash, tag, hidden),
    },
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
    members: {
      members: createMembersService(lib),
      redeem: (accountId, code) => redeemLibraryInvite(pool, accountId, code),
      publicUrl: signIn.publicUrl,
    },
    devices: {
      devicePasswords: createDevicePasswordService(lib),
      dav: {
        db: lib,
        store,
        verify: (id, secret) => verifyDevicePassword(pool, id, secret),
        inLibrary: (grant, fn) => withLibrary(pool, grant.libraryId, grant.accountId, fn),
        enqueue: enqueueUpload,
      },
    },
    photosDirHost: config.PHOTOS_DIR_HOST,
    logger: overrides.logger ?? { level: config.LOG_LEVEL },
    trustProxy: config.TRUST_PROXY,
  });
}
