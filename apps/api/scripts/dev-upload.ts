/**
 * Feeds files to the upload pipeline (ADR-0012, D12.4) without a phone, for development and
 * tests, until uploads arrive over WebDAV:
 *   pnpm dev:upload [--library <id or name>] <file>...
 * Each file is stored in the library's upload source under its file name and queued for the
 * worker to process, exactly as an upload would be.
 */
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { adminDatabaseUrl, loadConfig, storageSettings } from '../src/config.ts';
import { createDb } from '../src/db/client.ts';
import { scopedDb, withLibrary } from '../src/db/scope.ts';
import { startBoss } from '../src/jobs/client.ts';
import { libraryJob } from '../src/jobs/library-jobs.ts';
import { Queues } from '../src/jobs/queues.ts';
import { acceptUpload, UploadRefused } from '../src/library/uploads.ts';
import { originalStoreFor } from '../src/storage/originals-config.ts';
import { createBlobStore } from '../src/storage/blob-store.ts';
import { pickLibrary } from './library-arg.ts';

const args = process.argv.slice(2);
const config = loadConfig();
const admin = createDb(adminDatabaseUrl(config));
const library = await pickLibrary(admin.db, args);
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--library');
if (!files.length) {
  console.error('Usage: pnpm dev:upload [--library <id or name>] <file>...');
  process.exit(1);
}
const { pool } = createDb(config.DATABASE_URL);
const boss = await startBoss(config.DATABASE_URL, 'api');
const store = originalStoreFor(config, createBlobStore(storageSettings(config)));
const db = scopedDb();
let failed = 0;
for (const file of files) {
  try {
    const r = await withLibrary(pool, library.id, null, () =>
      acceptUpload(
        {
          db,
          store,
          enqueue: async (uploadId) =>
            void (await boss.send(Queues.ingestUpload, libraryJob({ uploadId }))),
        },
        { path: path.basename(file), body: createReadStream(file) },
      ),
    );
    console.log(`${file}: ${r.status} (${r.kind})`);
  } catch (err) {
    failed++;
    console.error(
      `${file}: ${err instanceof UploadRefused ? err.message : (err as Error).message}`,
    );
  }
}
await boss.stop({ graceful: true });
await pool.end();
await admin.pool.end();
process.exit(failed ? 1 : 0);
