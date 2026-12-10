import { createHash } from 'node:crypto';
import path from 'node:path';
import { PgBoss } from 'pg-boss';
import {
  approveLibrary,
  attachFolder,
  CommandError,
  declineLibrary,
  findAccount,
  listActions,
  relinkAccount,
  setAccountDisabled,
  setQuota,
  setAnalysisAllowance,
} from './admin/commands.ts';
import { backupHealth } from './backups/health.ts';
import {
  forgetGeneratedImages,
  isLibraryEmpty,
  listRuns,
  restoreBackup,
} from './backups/service.ts';
import {
  adminDatabaseUrl,
  backupStorageSettings,
  type Config,
  loadConfig,
  parseSize,
  storageSettings,
} from './config.ts';
import { createSource } from './library/source.ts';
import { createBlobStore, initBuckets } from './storage/blob-store.ts';
import { createDb, type Db } from './db/client.ts';
import { runMigrations } from './db/migrations.ts';
import { Queues } from './jobs/queues.ts';
import { lastProtectedAt, missingOriginals, restoreOriginals } from './backups/protection.ts';
import { originalStoreFor } from './storage/originals-config.ts';
import { createModelClient } from './analysis/model-client.ts';
import { loadPlaces, placesDir } from './library/places.ts';
import { collectStatus, createSystemChecks } from './system/checks.ts';

// Server commands (ADR-0011, D11.2), for whoever runs the server. Run inside a container, e.g.
//   docker compose exec api node dist/cli.js actions
interface Command {
  usage: string;
  help: string;
  run(ctx: { db: Db; config: Config; args: string[] }): Promise<void>;
}

const flag = (args: string[], name: string) => args.includes(`--${name}`);
const option = (args: string[], name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = (args: string[]) => {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i]!.startsWith('--')) {
      if (['issuer', 'subject'].includes(args[i]!.slice(2))) i++;
      continue;
    }
    out.push(args[i]!);
  }
  return out;
};
const need = (value: string | undefined, usage: string) => {
  if (!value) throw new CommandError(`Usage: ${usage}`);
  return value;
};

const ago = (d: Date) => {
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};
const size = (bytes: number | null) =>
  bytes === null ? 'unlimited' : `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;

const commands: Record<string, Command> = {
  actions: {
    usage: 'actions [--all]',
    help: 'Server actions waiting on you, oldest first: library approvals and backup problems. --all adds resolved ones.',
    async run({ db, args }) {
      const rows = await listActions(db, { all: flag(args, 'all') });
      if (!rows.length) {
        console.log(flag(args, 'all') ? 'No server actions.' : 'No open server actions.');
        return;
      }
      for (const r of rows) {
        const resolved = r.resolvedAt ? `, ${r.resolvedBy} ${ago(r.resolvedAt)}` : '';
        console.log(`${r.kind}  ${r.status}${resolved}  ${ago(r.createdAt)}`);
        console.log(`  ${r.summary}`);
        if (r.libraryId) console.log(`  library ${r.libraryId}`);
      }
    },
  },
  'libraries:approve': {
    usage: 'libraries:approve <library-id>',
    help: 'Approve a pending library: its creator becomes its admin and it gets DEFAULT_LIBRARY_QUOTA (ADR-0010, D10.3).',
    async run({ db, config, args }) {
      const id = need(positional(args)[0], this.usage);
      const allowance = config.DEFAULT_ANALYSIS_ALLOWANCE ?? null;
      const r = await approveLibrary(db, id, config.DEFAULT_LIBRARY_QUOTA, allowance);
      console.log(
        `Approved "${r.name}"; ${r.adminEmail ?? 'its creator'} is its admin. Quota: ${size(config.DEFAULT_LIBRARY_QUOTA)}. Analyses per month: ${allowance ?? 'unlimited'}.`,
      );
    },
  },
  'libraries:decline': {
    usage: 'libraries:decline <library-id>',
    help: 'Decline a pending library: it is removed, and its creator can ask again.',
    async run({ db, args }) {
      const id = need(positional(args)[0], this.usage);
      const r = await declineLibrary(db, id);
      console.log(
        `Declined and removed "${r.name}" (asked for by ${r.creatorEmail ?? 'unknown'}).`,
      );
    },
  },
  'libraries:quota': {
    usage: 'libraries:quota <library-id> <size|unlimited>',
    help: "Change a library's storage quota, e.g. 500GB or unlimited (ADR-0010, D10.4).",
    async run({ db, args }) {
      const [id, value] = positional(args);
      need(id && value, this.usage);
      const bytes = value === 'unlimited' ? null : parseSize(value!);
      if (bytes === null && value !== 'unlimited') {
        throw new CommandError(`Not a size: ${value}. Use e.g. 500GB, 2TB or unlimited.`);
      }
      const r = await setQuota(db, id!, bytes);
      console.log(`"${r.name}": quota ${size(bytes)}, ${size(r.usedBytes)} used.`);
    },
  },
  'libraries:analysis-allowance': {
    usage: 'libraries:analysis-allowance <library-id> <count|unlimited>',
    help: "Change a library's photo analyses per month, e.g. 2000 or unlimited (ADR-0015, D15.5).",
    async run({ db, args }) {
      const [id, value] = positional(args);
      need(id && value, this.usage);
      const count = value === 'unlimited' ? null : Number(value);
      if (count !== null && (!Number.isInteger(count) || count < 0)) {
        throw new CommandError(`Not a count: ${value}. Use e.g. 2000 or unlimited.`);
      }
      const r = await setAnalysisAllowance(db, id!, count);
      console.log(
        `"${r.name}": ${count ?? 'unlimited'} analyses per month, ${r.used} used this month. Waiting photos are queued within the hour.`,
      );
    },
  },
  'accounts:disable': {
    usage: 'accounts:disable <email|account-id>',
    help: 'Disable an account: it is signed out everywhere and can no longer sign in.',
    async run({ db, args }) {
      const a = await findAccount(db, need(positional(args)[0], this.usage));
      await setAccountDisabled(db, a.id, true);
      console.log(`Disabled ${a.email} (${a.id}) and ended its sessions.`);
    },
  },
  'accounts:enable': {
    usage: 'accounts:enable <email|account-id>',
    help: 'Re-enable a disabled account.',
    async run({ db, args }) {
      const a = await findAccount(db, need(positional(args)[0], this.usage));
      await setAccountDisabled(db, a.id, false);
      console.log(`Enabled ${a.email} (${a.id}).`);
    },
  },
  'accounts:relink': {
    usage: 'accounts:relink <email|account-id> --issuer <url> --subject <sub>',
    help: "Tie an account to a new identity at the provider (a replaced provider, or a lost identity). The provider's user id is the subject.",
    async run({ db, args }) {
      const issuer = need(option(args, 'issuer'), this.usage);
      const subject = need(option(args, 'subject'), this.usage);
      const a = await findAccount(db, need(positional(args)[0], this.usage));
      await relinkAccount(db, a.id, issuer, subject);
      console.log(`${a.email} now signs in as ${subject} at ${issuer}.`);
    },
  },
  'backup:run': {
    usage: 'backup:run',
    help: 'Back up the database now, then protect uploaded originals (ADR-0012, D12.7); the worker runs it. Waits for the result.',
    async run({ db, config }) {
      const since = new Date();
      const boss = new PgBoss({
        connectionString: config.DATABASE_URL,
        schema: 'pgboss',
        createSchema: false,
        supervise: false,
        schedule: false,
      });
      await boss.start();
      try {
        await boss.send(Queues.backup, { trigger: 'manual' });
      } finally {
        await boss.stop({ graceful: false });
      }
      console.log('Backup queued; waiting for the worker …');
      for (let i = 0; i < 30 * 60; i++) {
        const run = (await listRuns(db, 5)).find(
          (r) => r.trigger === 'manual' && r.startedAt >= since && r.status !== 'running',
        );
        // Done once uploaded originals are dealt with too (D12.7).
        if (run?.status === 'succeeded' && run.protectionStatus) {
          console.log(`Backup ${run.fileName} written (${run.sizeBytes} bytes).`);
          console.log(
            `Uploaded originals: ${run.protectionStatus}${run.originalsCopied !== null ? `, ${run.originalsCopied} copied` : ''}.`,
          );
          if (run.protectionStatus === 'failed') {
            throw new CommandError('Uploaded originals are not protected: see `actions`.');
          }
          return;
        }
        if (run?.status === 'failed') throw new CommandError(`Backup failed: ${run.error}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new CommandError('No result after 30 minutes. Is the worker running? See `status`.');
    },
  },
  'backup:status': {
    usage: 'backup:status',
    help: 'Backup health and recent runs.',
    async run({ db, config }) {
      const runs = await listRuns(db, 10);
      const h = backupHealth(runs);
      console.log(
        `Backups: ${h.state}${h.lastSuccessAt ? `, last success ${ago(h.lastSuccessAt)}` : ''}. Schedule ${config.BACKUP_SCHEDULE} (${config.TZ}), kept ${config.BACKUP_RETENTION_DAYS} days.`,
      );
      const protectedAt = await lastProtectedAt(db);
      console.log(
        config.ORIGINALS_PROTECTION === 'external'
          ? 'Uploaded originals: protection external (replication outside the app; not verified by the app).'
          : `Uploaded originals: protection ${config.ORIGINALS_PROTECTION}, ${protectedAt ? `last protected ${ago(protectedAt)}` : 'not protected yet'}.`,
      );
      for (const r of runs) {
        const detail = r.status === 'failed' ? r.error : r.fileName;
        const originals = r.protectionStatus
          ? `  originals ${r.protectionStatus}${r.originalsCopied ? ` (${r.originalsCopied} copied)` : ''}`
          : '';
        console.log(
          `  ${r.startedAt.toISOString()}  ${r.trigger.padEnd(9)} ${r.status.padEnd(9)} ${detail ?? ''}${originals}`,
        );
      }
    },
  },
  'storage:init': {
    usage: 'storage:init',
    help: 'Create the storage buckets if needed, with versioning and the staging clean-up rule (ADR-0012, D12.5). The migrate step runs it.',
    async run({ config }) {
      for (const line of await initBuckets(storageSettings(config), backupStorageSettings(config)))
        console.log(line);
    },
  },
  'places:load': {
    usage: 'places:load [--force]',
    help: 'Load the GeoNames place files (PLACES_DIR, default ./geonames) and name every photo’s location again (ADR-0016, D16.3). The migrate step runs it; unchanged files are skipped unless --force.',
    async run({ db, config, args }) {
      const dir = placesDir(config.PLACES_DIR);
      const r = await loadPlaces(db, dir, { force: args.includes('--force') });
      if (!r.sha256) throw new CommandError(`No place files in ${dir}.`);
      console.log(
        `${r.count.toLocaleString()} places ${r.loaded ? 'loaded; photos renamed' : 'already loaded'} (sha256 ${r.sha256.slice(0, 12)}…).`,
      );
    },
  },
  'libraries:attach-folder': {
    usage: 'libraries:attach-folder <library-id> <folder>',
    help: 'Index a folder under the photos root (/photos in Docker) in one library, read-only (ADR-0012, D12.1). A library has at most one; a folder belongs to one library. The uploads folder is never indexed (ADR-0014).',
    async run({ db, config, args }) {
      const [id, folder] = positional(args);
      const r = await attachFolder(
        db,
        need(id, this.usage),
        need(folder, this.usage),
        (rel) => createSource(path.join(config.PHOTOS_SOURCE_DIR, rel)).isAvailable(),
        config.PHOTOS_UPLOADS_DIR,
      );
      console.log(
        `Attached "${r.path || '/'}" to "${r.name}". Its admins can scan it from Settings.`,
      );
    },
  },
  'backup:list': {
    usage: 'backup:list',
    help: 'The database dumps in the backup bucket, newest first: the names restore takes.',
    async run({ config }) {
      const backups = createBlobStore(backupStorageSettings(config));
      const dumps = [];
      for await (const o of backups.list('db/')) {
        if (o.key.endsWith('.dump')) dumps.push(o);
      }
      dumps.sort((a, b) => b.key.localeCompare(a.key));
      if (!dumps.length) console.log(`No dumps in bucket ${backups.bucket}.`);
      for (const d of dumps) {
        console.log(`${d.key.slice('db/'.length)}  ${(d.size / 1e6).toFixed(1)} MB`);
      }
    },
  },
  'backup:verify': {
    usage: 'backup:verify <backup>',
    help: 'Read a dump back from the backup bucket and check it against the SHA-256 recorded when it was made.',
    async run({ db, config, args }) {
      const name = need(positional(args)[0], this.usage);
      const runs = await listRuns(db, 1000);
      const run = runs.find((r) => r.fileName === name && r.status === 'succeeded');
      if (!run?.sha256) throw new CommandError(`No successful backup named ${name} is recorded.`);
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of await createBlobStore(backupStorageSettings(config)).get(
        `db/${name}`,
      )) {
        hash.update(chunk as Buffer);
        size += (chunk as Buffer).length;
      }
      const ok = hash.digest('hex') === run.sha256 && size === run.sizeBytes;
      console.log(ok ? `OK ${name}: ${size} bytes, SHA-256 matches` : `MISMATCH ${name}`);
      if (!ok) process.exitCode = 1;
    },
  },
  restore: {
    usage: 'restore <backup> [--force] [--originals]',
    help: 'Restore a backup (a dump name from backup:list, or a dump file) over this database, then apply migrations (ADR-0012, D12.7). Refuses if libraries already hold data, unless --force. --originals also copies uploaded originals back from the backup bucket (ORIGINALS_PROTECTION=copy) into the bucket or the uploads folder (ADR-0014). Then checks that every uploaded original exists, and fails if any is missing. See docs/operations/restore.md.',
    async run({ db, config, args }) {
      const file = need(positional(args)[0], this.usage);
      if (!flag(args, 'force') && !(await isLibraryEmpty(db))) {
        throw new CommandError(
          'This database already holds library data. Restoring would replace it.\n' +
            'Re-run with --force if that is what you want.',
        );
      }
      console.log(`Restoring ${path.basename(file)} …`);
      const store = originalStoreFor(config, createBlobStore(storageSettings(config)));
      const backups = createBlobStore(backupStorageSettings(config));
      const where =
        store.kind === 'folder'
          ? `the uploads folder (${config.PHOTOS_UPLOADS_DIR})`
          : `bucket ${createBlobStore(storageSettings(config)).bucket}`;
      await restoreBackup(config, backups, file);
      await runMigrations(db);
      await forgetGeneratedImages(db);
      console.log('Database restored.');
      if (flag(args, 'originals')) {
        console.log(`Copying uploaded originals from ${backups.bucket} to ${where} …`);
        const r = await restoreOriginals(db, store, backups);
        console.log(`  ${r.copied} copied (${(r.bytes / 1e6).toFixed(1)} MB)`);
        for (const f of r.failed.slice(0, 20)) console.error(`  ✗ ${f.key}: ${f.error}`);
      }
      const missing = await missingOriginals(db, store);
      if (missing.length) {
        for (const k of missing.slice(0, 20)) console.error(`  missing: ${k}`);
        throw new CommandError(
          `${missing.length} uploaded original(s) the database refers to are not in ${where}. ` +
            (flag(args, 'originals')
              ? 'They are not in the backup bucket either.'
              : 'With ORIGINALS_PROTECTION=copy, re-run with --originals; with versioning, restore the objects’ earlier versions in the bucket.'),
        );
      }
      console.log(
        'Every uploaded original is in place. Start the api and worker: missing thumbnails are regenerated when the worker starts.',
      );
    },
  },
  status: {
    usage: 'status',
    help: 'Deployment status: database, worker, photos root, object storage, backups and open server actions.',
    async run({ db, config }) {
      const stores = {
        main: createBlobStore(storageSettings(config)),
        backups: createBlobStore(backupStorageSettings(config)),
      };
      const s = await collectStatus(createSystemChecks(db, stores), config);
      const line = (name: string, status: string, detail: string) =>
        console.log(
          `${status === 'ok' ? '✓' : status === 'degraded' ? '!' : '✗'} ${name.padEnd(14)} ${detail}`,
        );
      console.log(`Photos ${s.version}: ${s.status}`);
      line('database', s.database.status, s.database.error ?? `${s.database.latencyMs} ms`);
      line(
        'worker',
        s.worker.status,
        s.worker.lastHeartbeatAt
          ? `last heartbeat ${ago(new Date(s.worker.lastHeartbeatAt))}`
          : 'never seen',
      );
      line(
        'photos root',
        s.source.status,
        `${s.source.path}: ${s.source.readable ? 'readable' : 'not readable'}${
          config.ORIGINALS_STORE === 'folder'
            ? s.source.writable
              ? `, writable: uploads go to ${config.PHOTOS_UPLOADS_DIR}/`
              : ', READ-ONLY (uploads need it writable: ORIGINALS_STORE=folder)'
            : s.source.writable
              ? ', WRITABLE (should be read-only: uploads are in object storage)'
              : ', read-only'
        }`,
      );
      line(
        'storage',
        s.storage.status,
        s.storage.buckets
          .map((b) => `${b.name}: ${b.reachable ? 'reachable' : 'NOT reachable'}`)
          .join(', '),
      );
      const model = createModelClient(config);
      line(
        'analysis',
        model && !(await model.reachable()) ? 'degraded' : 'ok',
        model
          ? `${model.model} (${model.hosting}): ${(await model.reachable()) ? 'reachable' : 'NOT reachable'}`
          : 'no model service configured',
      );
      line(
        'backups',
        s.backup.status,
        `${s.backup.state}${s.backup.lastSuccessAt ? `, last success ${ago(new Date(s.backup.lastSuccessAt))}` : ''}`,
      );
      const open = (await listActions(db)).length;
      line(
        'actions',
        open ? 'degraded' : 'ok',
        open ? `${open} open: see \`actions\`` : 'none open',
      );
    },
  },
};

const [name, ...args] = process.argv.slice(2);
const command = name ? commands[name] : undefined;
if (!command) {
  console.log('Usage: node dist/cli.js <command>\n');
  for (const c of Object.values(commands)) console.log(`  ${c.usage}\n      ${c.help}\n`);
  process.exit(name ? 1 : 0);
}

const config = loadConfig();
// Server commands run as the table owner: they work across libraries (ADR-0011, D11.2).
const { db, pool } = createDb(adminDatabaseUrl(config));
try {
  await command.run({ db, config, args });
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
