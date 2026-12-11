import { refreshAlbumSearchText } from './library/search-index.ts';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  failInterruptedRuns,
  hasAnySuccessfulBackup,
  runBackup,
  type BackupTrigger,
} from './backups/service.ts';
import { createSessionStore } from './auth/sessions.ts';
import { adminDatabaseUrl, backupStorageSettings, loadConfig, storageSettings } from './config.ts';
import { createDb } from './db/client.ts';
import { META_WORKER_HEARTBEAT, setMeta } from './db/meta.ts';
import { scanRuns } from './db/schema.ts';
import { startBoss } from './jobs/client.ts';
import { inLibraryScope } from './jobs/library-jobs.ts';
import { scopedDb, withLibrary } from './db/scope.ts';
import { Queues } from './jobs/queues.ts';
import { enqueueDerivatives } from './library/api.ts';
import { generateDerivatives } from './library/derive.ts';
import { getSettings } from './library/settings.ts';
import { runScan } from './library/scanner.ts';
import { createMetadataReader } from './library/extract.ts';
import { createOriginals } from './library/originals.ts';
import { processUpload } from './library/uploads.ts';
import { createBlobStore } from './storage/blob-store.ts';
import { originalStoreFor } from './storage/originals-config.ts';
import { createModelClient } from './analysis/model-client.ts';
import { queueNewPhoto, sweepAnalysis } from './analysis/analyze.ts';
import { analyzePhoto } from './analysis/job.ts';
import { createImageEmbedder, modelsDir } from './similarity/clip.ts';
import { embedPhoto, queueEmbeddings, sweepEmbeddings } from './similarity/embed.ts';
import { createFaceEngine } from './faces/engine.ts';
import {
  facesEnabled,
  proposeMerges,
  queueFaceScans,
  scanFaces,
  sweepFaces,
} from './faces/faces.ts';
import { checkBackups, protectOriginals, recordProtection } from './backups/protection.ts';

// Background worker: runs from the same image as the API with a different command, so it can
// be scaled or deployed separately.
// Library work runs as the app role in each job's library scope (src/jobs/library-jobs.ts);
// backups and resuming scans across libraries use the owner connection.
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const admin = createDb(adminDatabaseUrl(config));
const lib = scopedDb();
const boss = await startBoss(config.DATABASE_URL, 'worker');
const blob = createBlobStore(storageSettings(config));
const backupBlob = createBlobStore(backupStorageSettings(config));
const store = originalStoreFor(config, blob);
const model = createModelClient(config);
const originals = createOriginals(lib, store, config.PHOTOS_SOURCE_DIR, config.PHOTOS_UPLOADS_DIR);

// Heartbeat, shown on the status page.
await boss.work(Queues.heartbeat, async () => {
  await setMeta(db, META_WORKER_HEARTBEAT, { at: new Date().toISOString() });
});
await boss.schedule(Queues.heartbeat, '* * * * *');
await boss.send(Queues.heartbeat, {});

// Expired account and viewer sessions.
const sessions = createSessionStore(db);
await boss.work(Queues.purgeSessions, async () => {
  const n = await sessions.purgeExpired();
  if (n > 0) console.log(`purged ${n} expired sessions`);
});
await boss.schedule(Queues.purgeSessions, '17 3 * * *');

// Database backups (ADR-0007, D7.1).
await failInterruptedRuns(admin.db);
await boss.work<{ trigger?: BackupTrigger }>(Queues.backup, async ([job]) => {
  const { run, pruned } = await runBackup(
    admin.db,
    config,
    backupBlob,
    job?.data.trigger ?? 'scheduled',
  );
  if (run.status === 'succeeded') {
    console.log(`backup ${run.fileName} written (${run.sizeBytes} bytes); pruned ${pruned.length}`);
    // Then uploaded originals (ADR-0012, D12.7).
    const p = await protectOriginals(
      admin.db,
      config.ORIGINALS_PROTECTION,
      blob,
      backupBlob,
      store,
    );
    await recordProtection(admin.db, run.id, p);
    (p.status === 'failed' ? console.error : console.log)(`originals: ${p.status}: ${p.detail}`);
  } else {
    console.error(`backup failed: ${run.error}`);
  }
});
// Hourly: an overdue backup, or versioning switched off, raises a server action (D11.2).
await boss.work(Queues.protectionCheck, async () => {
  const r = await checkBackups(admin.db, config.ORIGINALS_PROTECTION, blob);
  if (r.overdue) console.error('backup overdue');
});
await boss.schedule(Queues.protectionCheck, '23 * * * *');
await boss.schedule(
  Queues.backup,
  config.BACKUP_SCHEDULE,
  { trigger: 'scheduled' },
  { tz: config.TZ },
);
// A fresh install gets its first backup right away instead of waiting for the schedule.
if (!(await hasAnySuccessfulBackup(admin.db)))
  await boss.send(Queues.backup, { trigger: 'initial' });

// Generated images missing for any library (after a restore, D7.2 and D12.7, or a lost
// derived/ prefix) are queued on start: a library with only uploads has nothing to scan.
for (const { id } of (
  await admin.db.execute<{ id: string }>(sql`select id from libraries where status = 'approved'`)
).rows) {
  const n = await withLibrary(pool, id, null, () => enqueueDerivatives(lib, boss));
  if (n > 0) console.log(`queued thumbnails for ${n} photos in library ${id}`);
}

// Scanning a library's folder (ADR-0002, D12.1), processing uploads (D12.4) and generating
// thumbnails.
const metadata = createMetadataReader(Math.min(config.WORKER_CONCURRENCY, 4));
const scanDeps = {
  db: lib,
  metadata,
  defaultZone: config.TZ,
  concurrency: config.WORKER_CONCURRENCY,
  log: (m: string) => console.log(m),
  onReconciled: async () => {
    const n = await enqueueDerivatives(lib, boss);
    if (n) console.log(`queued thumbnails for ${n} images`);
  },
};
await boss.work<{ runId: string; libraryId: string }>(
  Queues.scan,
  inLibraryScope(pool, async (job) => {
    // Read the library's default zone at scan time: it can change in Settings (R3).
    const { defaultTimeZone } = await getSettings(lib, config.TZ);
    const folder = await originals.folder();
    if (!folder) {
      await lib
        .update(scanRuns)
        .set({
          status: 'failed',
          finishedAt: new Date(),
          error: 'No folder is attached to this library.',
        })
        .where(eq(scanRuns.id, job.data.runId));
      return;
    }
    await runScan(
      {
        ...scanDeps,
        source: folder.source,
        sourceId: folder.sourceId,
        defaultZone: defaultTimeZone,
      },
      job.data.runId,
    );
  }),
);
// Workers poll every 2 s; with a backlog (a phone's first backup, a scan) they fetch
// continuously instead, or each worker would process one job per poll.
const backlog = { localConcurrency: config.WORKER_CONCURRENCY, burstWhenReadyExceeds: 4 };
await boss.work<{ hash: string; libraryId: string }>(
  Queues.derive,
  backlog,
  inLibraryScope(pool, async (job) => {
    await generateDerivatives(lib, originals, blob, job.data.hash);
    // A new photo's preview exists: analyze it ahead of the backlog (ADR-0015, D15.4), and
    // embed it for image similarity (ADR-0016, D16.4).
    if (model) await queueNewPhoto(lib, boss, job.data.hash);
    await queueEmbeddings(boss, [job.data.hash], 10);
    // And find its faces, if the library has face recognition on (ADR-0016, D16.1).
    if (await facesEnabled(lib)) await queueFaceScans(boss, [job.data.hash], 10);
  }),
);

// Image embeddings (ADR-0016, D16.4, D16.5): CLIP on the CPU, a few at a time.
const embedder = createImageEmbedder(modelsDir(config.MODELS_DIR));
await boss.work<{ hash: string; libraryId: string }>(
  Queues.embed,
  { localConcurrency: config.EMBED_CONCURRENCY, burstWhenReadyExceeds: 4 },
  inLibraryScope(pool, async (job) => {
    await embedPhoto(lib, blob, embedder, job.data.libraryId, job.data.hash);
  }),
);
await boss.work(Queues.embedSweep, async () => {
  for (const { id } of (
    await admin.db.execute<{ id: string }>(sql`select id from libraries where status = 'approved'`)
  ).rows) {
    const n = await withLibrary(pool, id, null, () => sweepEmbeddings(lib, boss));
    if (n) console.log(`queued image embeddings of ${n} photos in library ${id}`);
  }
});
await boss.schedule(Queues.embedSweep, '17 * * * *');
await boss.send(Queues.embedSweep, {});

// Faces (ADR-0016, D16.1, D16.2): YuNet and SFace on the CPU, in libraries that switched it on.
const faceEngine = await createFaceEngine(modelsDir(config.MODELS_DIR));
await boss.work<{ hash: string; libraryId: string }>(
  Queues.faces,
  { localConcurrency: config.FACE_CONCURRENCY, burstWhenReadyExceeds: 4 },
  inLibraryScope(pool, async (job) => {
    await scanFaces(lib, blob, faceEngine, job.data.libraryId, job.data.hash);
  }),
);
const approvedLibraries = async () =>
  (await admin.db.execute<{ id: string }>(sql`select id from libraries where status = 'approved'`))
    .rows;
await boss.work(Queues.faceSweep, async () => {
  for (const { id } of await approvedLibraries()) {
    const n = await withLibrary(pool, id, null, () => sweepFaces(lib, boss));
    if (n) console.log(`queued face detection of ${n} photos in library ${id}`);
  }
});
await boss.schedule(Queues.faceSweep, '27 * * * *');
await boss.send(Queues.faceSweep, {});
// "Same person?" proposals, nightly (A13).
await boss.work(Queues.faceMerges, async () => {
  for (const { id } of await approvedLibraries()) {
    await withLibrary(pool, id, null, async () => {
      if (await facesEnabled(lib)) await proposeMerges(lib);
    });
  }
});
await boss.schedule(Queues.faceMerges, '41 3 * * *');

// Photo analysis (ADR-0015): one model request per photo, ANALYSIS_CONCURRENCY at a time.
const ANALYSIS_RETRIES = 3;
await boss.work<{ hash: string; libraryId: string }>(
  Queues.analysis,
  // Fetch continuously with a backlog (a library's first analysis), as for thumbnails.
  { localConcurrency: config.ANALYSIS_CONCURRENCY, burstWhenReadyExceeds: 4 },
  async (jobs) => {
    for (const job of jobs) {
      const outcome = await analyzePhoto(
        { pool, db: lib, blob, client: model },
        job.data.libraryId,
        job.data.hash,
        job.retryCount >= ANALYSIS_RETRIES,
      );
      if (outcome === 'failed') console.error(`analysis failed for ${job.data.hash}`);
    }
  },
);
// Hourly, and on start: queue what's waiting in each library, within its allowance (D15.5).
await boss.work(Queues.analysisSweep, async () => {
  if (!model) return;
  for (const { id } of (
    await admin.db.execute<{ id: string }>(sql`select id from libraries where status = 'approved'`)
  ).rows) {
    const n = await withLibrary(pool, id, null, () => sweepAnalysis(lib, boss));
    if (n) console.log(`queued analysis of ${n} photos in library ${id}`);
  }
});
await boss.schedule(Queues.analysisSweep, '7 * * * *');
await boss.send(Queues.analysisSweep, {});
await boss.work<{ uploadId: string; libraryId: string }>(
  Queues.ingestUpload,
  backlog,
  inLibraryScope(pool, async (job) => {
    await processUpload(
      {
        db: lib,
        originals,
        metadata,
        defaultZone: async () => (await getSettings(lib, config.TZ)).defaultTimeZone,
        queueDerivatives: (hash) => enqueueDerivatives(lib, boss, hash),
      },
      job.data.uploadId,
    );
  }),
);
await boss.work<{ albumId: string; libraryId: string }>(
  Queues.searchReindex,
  inLibraryScope(pool, async (job) => {
    await refreshAlbumSearchText(lib, job.data.albumId);
  }),
);
// Resume scans interrupted by a restart; one scan per library (exclusive per singleton key).
for (const run of await admin.db
  .select({ id: scanRuns.id, libraryId: scanRuns.libraryId })
  .from(scanRuns)
  .where(inArray(scanRuns.status, ['queued', 'running']))) {
  await boss.send(
    Queues.scan,
    { runId: run.id, libraryId: run.libraryId },
    { singletonKey: run.libraryId },
  );
}

console.log('worker started');

const shutdown = async (signal: string) => {
  console.log(`worker shutting down (${signal})`);
  await boss.stop({ graceful: true });
  await metadata.close();
  await pool.end();
  await admin.pool.end();
  process.exit(0);
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
