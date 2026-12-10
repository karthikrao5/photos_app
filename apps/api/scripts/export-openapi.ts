import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.ts';
import { passwordLoginMethod } from '../src/auth/methods/password.ts';

// Builds the app with stub dependencies (no DB needed) and writes the OpenAPI spec that the
// typed client in packages/api-client is generated from.
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../../packages/api-client/openapi.json');

const unused = () => Promise.reject(new Error('not available during export'));
const app = await buildApp({
  inLibrary: (_id, fn) => fn(),
  libraries: { listOpen: unused, isOpen: unused, ensureFirst: unused },
  config: { APP_VERSION: 'dev', PHOTOS_SOURCE_DIR: '/photos', DATA_DIR: '/data' },
  checks: { database: unused, workerHeartbeat: unused, pathAccess: unused, backup: unused },
  backups: { get: unused, request: unused },
  browse: {
    timelineIndex: unused,
    timelineDays: unused,
    undated: unused,
    item: unused,
    derivative: unused,
    original: unused,
    openOriginal: () => {
      throw new Error('unused');
    },
    fullJpeg: unused,
    openDerived: () => {
      throw new Error('unused');
    },
    list: unused,
    counts: unused,
    emptyTrash: unused,
  },
  share: {
    enabled: true,
    invites: new Proxy({}, { get: () => unused }) as never,
    sessions: new Proxy({}, { get: () => unused }) as never,
    browse: new Proxy({}, { get: () => unused }) as never,
    redeem: unused,
  },
  maintenance: {
    missing: { list: unused, backupAge: unused, forget: unused },
    duplicates: { list: unused, all: unused },
  },
  organize: {
    albums: { list: unused, get: unused, create: unused, update: unused, remove: unused },
    folders: { get: unused },
  },
  curation: {
    edits: { apply: unused, undo: unused, recent: unused, itemHistory: unused },
    suggest: unused,
    getSettings: unused,
    updateSettings: unused,
  },
  library: {
    startScan: unused,
    pauseScan: unused,
    resumeScan: unused,
    cancelScan: unused,
    currentScan: unused,
    stats: unused,
    rebuildThumbnails: unused,
  },
  auth: {
    sessions: {
      create: unused,
      resolve: unused,
      revoke: unused,
      revokeAllOwner: unused,
      purgeExpired: unused,
    },
    loginMethod: passwordLoginMethod({
      owner: {
        getPasswordHash: unused,
        setInitialPassword: unused,
        changePassword: unused,
        clearPassword: unused,
      },
    }),
  },
});
await app.ready();
await writeFile(out, JSON.stringify(app.swagger(), null, 2) + '\n');
await app.close();
console.log(`OpenAPI spec written to ${out}`);
