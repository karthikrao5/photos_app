import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.ts';

// Builds the app with stub dependencies (no DB needed) and writes the OpenAPI spec that the
// typed client in packages/api-client is generated from.
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../../packages/api-client/openapi.json');

const unused = () => Promise.reject(new Error('not available during export'));
const app = await buildApp({
  inLibrary: (_id, _account, fn) => fn(),
  libraries: { access: unused, open: unused, request: unused },
  libraryHealth: unused,
  config: { APP_VERSION: 'dev' },
  checks: { database: unused },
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
  suggestions: { accept: unused, setHidden: unused },
  analysis: {
    service: null,
    progress: unused,
    setEnabled: unused,
    reanalyze: unused,
    similarity: unused,
    interpret: unused,
  },
  faces: {
    progress: unused,
    setEnabled: unused,
    people: unused,
    crop: unused,
    actions: new Proxy({}, { get: () => unused }) as never,
  },
  uploads: {
    db: new Proxy({}, { get: () => unused }) as never,
    store: new Proxy({}, { get: () => unused }) as never,
    enqueue: unused,
  },
  devices: {
    devicePasswords: new Proxy({}, { get: () => unused }) as never,
    dav: {
      db: new Proxy({}, { get: () => unused }) as never,
      store: new Proxy({}, { get: () => unused }) as never,
      verify: unused,
      inLibrary: unused,
      enqueue: unused,
    },
  },
  members: {
    members: new Proxy({}, { get: () => unused }) as never,
    redeem: unused,
    publicUrl: 'http://localhost:8080',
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
    uploads: unused,
    retryUploads: unused,
  },
  auth: {
    sessions: {
      create: unused,
      resolve: unused,
      revoke: unused,
      revokeAllForAccount: unused,
      purgeExpired: unused,
    },
    accounts: { signIn: unused, active: unused, me: unused },
    oidc: { begin: unused, complete: unused, logoutUrl: unused },
    cookieSecret: 'export',
    publicUrl: 'http://localhost',
    inAccount: (_id, fn) => fn(),
  },
});
await app.ready();
await writeFile(out, JSON.stringify(app.swagger(), null, 2) + '\n');
await app.close();
console.log(`OpenAPI spec written to ${out}`);
