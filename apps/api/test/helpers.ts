import { createHash, randomBytes } from 'node:crypto';
import { buildApp, type AppDeps } from '../src/app.ts';
import { passwordLoginMethod } from '../src/auth/methods/password.ts';
import type { OwnerStore } from '../src/auth/owner.ts';
import { SESSION_IDLE_TTL_MS, type Session, type SessionStore } from '../src/auth/sessions.ts';
import type { BackupApi } from '../src/routes/backups.ts';
import type { LibraryApi } from '../src/routes/library.ts';
import type { BrowseApi } from '../src/library/browse.ts';
import type { OrganizeApi } from '../src/routes/albums.ts';
import type { CurationApi } from '../src/routes/edits.ts';
import type { SystemChecks } from '../src/system/checks.ts';

export { TEST_LIBRARY_ID } from './db/ids.ts';
import { TEST_LIBRARY_ID } from './db/ids.ts';

/** `/api/<library route>` → `/api/libraries/<test library>/<library route>` (plan M1). */
export function libUrl(url: string, libraryId = TEST_LIBRARY_ID): string {
  return url.replace(
    /^\/api\/(?!auth\/|public\/|backups|status|ready|health|libraries|docs)/,
    `/api/libraries/${libraryId}/`,
  );
}

export const testConfig = { APP_VERSION: 'test', PHOTOS_SOURCE_DIR: '/photos', DATA_DIR: '/data' };

/** In-memory stand-ins for the Postgres stores (those are covered by test/db/*.test.ts). */
export function memoryOwnerStore(
  initialHash: string | null = null,
): OwnerStore & { hash: string | null } {
  return {
    hash: initialHash,
    async getPasswordHash() {
      return this.hash;
    },
    async setInitialPassword(hash) {
      if (this.hash !== null) return false;
      this.hash = hash;
      return true;
    },
    async changePassword(hash) {
      this.hash = hash;
    },
    async clearPassword() {
      this.hash = null;
    },
  };
}

export function memorySessionStore(): SessionStore & { all: Map<string, Session> } {
  const all = new Map<string, Session>();
  const h = (t: string) => createHash('sha256').update(t).digest('base64url');
  return {
    all,
    async create(kind, _userAgent, viewer) {
      const token = randomBytes(32).toString('base64url');
      const now = new Date();
      const session: Session = {
        tokenHash: h(token),
        kind,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + SESSION_IDLE_TTL_MS),
        inviteId: viewer?.inviteId ?? null,
        libraryId: viewer?.libraryId ?? null,
      };
      all.set(session.tokenHash, session);
      return { token, session };
    },
    async resolve(token, now = new Date()) {
      const s = all.get(h(token));
      return s && s.expiresAt > now ? { session: s, touched: false } : null;
    },
    async revoke(token) {
      all.delete(h(token));
    },
    async revokeAllOwner() {
      for (const [k, s] of all) if (s.kind === 'owner') all.delete(k);
    },
    async purgeExpired() {
      return 0;
    },
  };
}

export function okChecks(): SystemChecks {
  return {
    database: async () => ({ status: 'ok', latencyMs: 1 }),
    workerHeartbeat: async () => new Date(),
    pathAccess: async (p) => ({ readable: true, writable: p === testConfig.DATA_DIR }),
    backup: async () => ({ state: 'ok', lastSuccessAt: new Date() }),
  };
}

/** Library API stub for route tests that don't touch the library (real one: test/db). */
export function unavailableLibraryApi(): LibraryApi {
  const no = () => Promise.reject(new Error('library not available in this test'));
  return {
    startScan: no,
    pauseScan: no,
    resumeScan: no,
    cancelScan: no,
    currentScan: no,
    stats: no,
    rebuildThumbnails: no,
  };
}

const unavailable = () => Promise.reject(new Error('not available in this test'));

export function unavailableOrganizeApi(): OrganizeApi {
  const no = () => Promise.reject(new Error('albums not available in this test'));
  return {
    albums: { list: no, get: no, create: no, update: no, remove: no },
    folders: { get: no },
  };
}

export function unavailableCurationApi(): CurationApi {
  const no = () => Promise.reject(new Error('curation not available in this test'));
  return {
    edits: { apply: no, undo: no, recent: no, itemHistory: no },
    suggest: no,
    getSettings: no,
    updateSettings: no,
  };
}

export function unavailableBrowseApi(): BrowseApi {
  const no = () => Promise.reject(new Error('browse not available in this test'));
  const throws = () => {
    throw new Error('browse not available in this test');
  };
  return {
    timelineIndex: no,
    timelineDays: no,
    undated: no,
    item: no,
    derivative: no,
    original: no,
    openOriginal: throws,
    fullJpeg: no,
    openDerived: throws,
    list: no,
    counts: no,
    emptyTrash: no,
  };
}

/** In-memory backups API: `queued` is true while a requested backup hasn't "run". */
export function memoryBackupApi(): BackupApi & { queued: boolean } {
  return {
    queued: false,
    async get() {
      return {
        state: 'ok',
        lastSuccessAt: null,
        running: this.queued,
        schedule: '0 3 * * *',
        retentionDays: 14,
        runs: [],
      };
    },
    async request() {
      if (this.queued) return false;
      this.queued = true;
      return true;
    },
  };
}

/** Cheap scrypt parameters so tests stay fast; production uses DEFAULT_SCRYPT. */
export const FAST_SCRYPT = { log2N: 10, r: 8, p: 1 };

export async function buildTestApp(
  overrides: Partial<Omit<AppDeps, 'auth'>> & {
    owner?: ReturnType<typeof memoryOwnerStore>;
    sessions?: ReturnType<typeof memorySessionStore>;
    rateLimit?: { max: number; timeWindow: string | number };
    setupToken?: string;
  } = {},
) {
  const owner = overrides.owner ?? memoryOwnerStore();
  const sessions = overrides.sessions ?? memorySessionStore();
  const app = await buildApp({
    inLibrary: (_libraryId, fn) => fn(),
    libraries: {
      listOpen: async () => [{ id: TEST_LIBRARY_ID, name: 'Test library' }],
      isOpen: async (id) => id === TEST_LIBRARY_ID,
      ensureFirst: async () => {},
    },
    config: testConfig,
    checks: okChecks(),
    ...overrides,
    backups: overrides.backups ?? memoryBackupApi(),
    library: overrides.library ?? unavailableLibraryApi(),
    browse: overrides.browse ?? unavailableBrowseApi(),
    curation: overrides.curation ?? unavailableCurationApi(),
    organize: overrides.organize ?? unavailableOrganizeApi(),
    share: overrides.share ?? {
      enabled: false,
      invites: new Proxy({}, { get: () => unavailable }) as never,
      sessions: memorySessionStore(),
      browse: new Proxy({}, { get: () => unavailable }) as never,
      redeem: unavailable,
    },
    maintenance: overrides.maintenance ?? {
      missing: { list: unavailable, backupAge: unavailable, forget: unavailable },
      duplicates: { list: unavailable, all: unavailable },
    },
    auth: {
      sessions,
      loginMethod: passwordLoginMethod({
        owner,
        scrypt: FAST_SCRYPT,
        rateLimit: overrides.rateLimit,
        setupToken: overrides.setupToken,
      }),
    },
  });
  // Tests name library routes as /api/<route>; send them to the test library's prefix.
  const inject = app.inject.bind(app) as (opts: unknown) => unknown;
  (app as { inject: unknown }).inject = (opts: string | { url?: string }) =>
    inject(
      typeof opts === 'string'
        ? libUrl(opts)
        : opts.url
          ? { ...opts, url: libUrl(opts.url) }
          : opts,
    );
  return { app, owner, sessions };
}

/** Extracts "name=value" from a Set-Cookie header, for sending back as a Cookie header. */
export function sessionCookie(res: { cookies: Array<{ name: string; value: string }> }): string {
  const c = res.cookies.find((c) => c.name === 'photos_session');
  if (!c) throw new Error('no session cookie set');
  return `${c.name}=${c.value}`;
}
