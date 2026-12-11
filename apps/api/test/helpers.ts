import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { MemberRole, MeResponse } from '@photos/shared';
import { buildApp, type AppDeps } from '../src/app.ts';
import type { AccountStore, VerifiedIdentity } from '../src/auth/accounts.ts';
import type { Oidc } from '../src/auth/oidc.ts';
import { SESSION_IDLE_TTL_MS, type Session, type SessionStore } from '../src/auth/sessions.ts';
import { LibraryRequestPendingError, type LibrariesService } from '../src/library/libraries.ts';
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
    /^\/api\/(?!auth\/|public\/|me$|ready|health|libraries|library-invites\/|device-passwords|docs)/,
    `/api/libraries/${libraryId}/`,
  );
}

export const testConfig = { APP_VERSION: 'test', PHOTOS_SOURCE_DIR: '/photos' };

/**
 * In-memory accounts, identities, libraries and memberships, standing in for the Postgres
 * stores (those are covered by test/db/*.test.ts).
 */
export interface MemoryWorld {
  accounts: Map<string, { id: string; email: string; name: string | null; disabled: boolean }>;
  identities: Map<string, string>;
  /** `${libraryId}|${accountId}` → role */
  members: Map<string, MemberRole>;
  libraries: Map<string, { id: string; name: string; status: 'pending' | 'approved'; by: string }>;
}

export function memoryWorld(): MemoryWorld {
  return {
    accounts: new Map(),
    identities: new Map(),
    members: new Map(),
    libraries: new Map([
      [TEST_LIBRARY_ID, { id: TEST_LIBRARY_ID, name: 'Test library', status: 'approved', by: '' }],
    ]),
  };
}

export function memoryAccountStore(
  world: MemoryWorld,
): Pick<AccountStore, 'signIn' | 'active' | 'me'> {
  return {
    async signIn(id: VerifiedIdentity) {
      const key = `${id.issuer}|${id.subject}`;
      const existing = world.identities.get(key);
      if (existing) {
        const a = world.accounts.get(existing)!;
        Object.assign(a, { email: id.email, name: id.name });
        return a.disabled ? { disabled: true as const } : { accountId: a.id, created: false };
      }
      const accountId = randomUUID();
      world.accounts.set(accountId, {
        id: accountId,
        email: id.email,
        name: id.name,
        disabled: false,
      });
      world.identities.set(key, accountId);
      return { accountId, created: true };
    },
    async active(accountId) {
      const a = world.accounts.get(accountId);
      return a && !a.disabled ? { id: a.id } : null;
    },
    async me(accountId): Promise<MeResponse> {
      const a = world.accounts.get(accountId)!;
      const libraries = [...world.members]
        .filter(([k]) => k.endsWith(`|${accountId}`))
        .map(([k, role]) => ({ lib: world.libraries.get(k.split('|')[0]!)!, role }))
        .filter(({ lib }) => lib.status === 'approved')
        .map(({ lib, role }) => ({ id: lib.id, name: lib.name, role }));
      const pending = [...world.libraries.values()]
        .filter((l) => l.status === 'pending' && l.by === accountId)
        .map((l) => ({ id: l.id, name: l.name, createdAt: new Date(0).toISOString() }));
      return {
        account: { id: a.id, email: a.email, name: a.name },
        libraries,
        pending,
        lastLibraryId: null,
      };
    },
  };
}

export function memoryLibraries(world: MemoryWorld): LibrariesService {
  return {
    async access(libraryId, accountId) {
      const a = world.accounts.get(accountId);
      if (!a || a.disabled) return { active: false, role: null };
      const lib = world.libraries.get(libraryId);
      const role = world.members.get(`${libraryId}|${accountId}`) ?? null;
      return { active: true, role: lib?.status === 'approved' ? role : null };
    },
    async open(libraryId) {
      const lib = world.libraries.get(libraryId)!;
      return { id: lib.id, name: lib.name };
    },
    async request(accountId, name) {
      const pending = [...world.libraries.values()].some(
        (l) => l.status === 'pending' && l.by === accountId,
      );
      if (pending) throw new LibraryRequestPendingError();
      const id = randomUUID();
      world.libraries.set(id, { id, name, status: 'pending', by: accountId });
      return { id, name };
    },
  };
}

export function memorySessionStore(): SessionStore & { all: Map<string, Session> } {
  const all = new Map<string, Session>();
  const h = (t: string) => createHash('sha256').update(t).digest('base64url');
  return {
    all,
    async create(owner) {
      const token = randomBytes(32).toString('base64url');
      const now = new Date();
      const viewer = 'inviteId' in owner ? owner : null;
      const session: Session = {
        tokenHash: h(token),
        kind: viewer ? 'viewer' : 'account',
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + SESSION_IDLE_TTL_MS),
        accountId: 'accountId' in owner ? owner.accountId : null,
        inviteId: viewer?.inviteId ?? null,
        libraryId: viewer?.libraryId ?? null,
        idToken: 'idToken' in owner ? (owner.idToken ?? null) : null,
      };
      all.set(session.tokenHash, session);
      return { token, session };
    },
    async resolve(token, now = new Date()) {
      const s = all.get(h(token));
      return s && s.expiresAt > now ? { session: s, touched: false } : null;
    },
    async revoke(token) {
      const s = all.get(h(token));
      all.delete(h(token));
      return s?.idToken ?? null;
    },
    async revokeAllForAccount(accountId) {
      for (const [k, s] of all) if (s.accountId === accountId) all.delete(k);
    },
    async purgeExpired() {
      return 0;
    },
  };
}

type FakeIdentity = VerifiedIdentity & { emailVerified?: boolean };

/**
 * A stand-in provider for route tests: `codes` maps an authorization code to the identity the
 * provider would vouch for. test/oidc.test.ts covers the real client against a stub provider.
 */
export function fakeOidc(): Oidc & { codes: Map<string, FakeIdentity> } {
  const codes = new Map<string, FakeIdentity>();
  return {
    codes,
    async begin(intent, next) {
      const flow = { state: randomUUID(), nonce: randomUUID(), verifier: randomUUID(), next };
      return { url: `https://idp.test/authorize?state=${flow.state}&intent=${intent}`, flow };
    },
    async complete(url, flow) {
      if (url.searchParams.get('error')) return { ok: false, reason: 'denied' };
      if (url.searchParams.get('state') !== flow.state) {
        return { ok: false, reason: 'failed', detail: 'state mismatch' };
      }
      const id = codes.get(url.searchParams.get('code') ?? '');
      if (!id) return { ok: false, reason: 'failed', detail: 'unknown code' };
      if (id.emailVerified === false) return { ok: false, reason: 'email_unverified' };
      const { emailVerified: _, ...identity } = id;
      return { ok: true, identity, idToken: `id-token-for-${identity.subject}` };
    },
    async logoutUrl(idToken) {
      return `https://idp.test/logout${idToken ? `?id_token_hint=${idToken}` : ''}`;
    },
  };
}

export function okChecks(): SystemChecks {
  return {
    database: async () => ({ status: 'ok', latencyMs: 1 }),
    workerHeartbeat: async () => new Date(),
    pathAccess: async () => ({ readable: true, writable: false }),
    backup: async () => ({ state: 'ok', lastSuccessAt: new Date() }),
    storage: async () => [{ name: 'photos', reachable: true }],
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
    uploads: no,
    retryUploads: no,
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

export const TEST_PUBLIC_URL = 'http://photos.test';

export async function buildTestApp(
  overrides: Partial<Omit<AppDeps, 'auth'>> & {
    sessions?: ReturnType<typeof memorySessionStore>;
    world?: MemoryWorld;
    oidc?: Oidc;
    rateLimit?: { max: number; timeWindow: string | number };
  } = {},
) {
  const sessions = overrides.sessions ?? memorySessionStore();
  const world = overrides.world ?? memoryWorld();
  const oidc = overrides.oidc ?? fakeOidc();
  const app = await buildApp({
    inLibrary: (_libraryId, _accountId, fn) => fn(),
    libraries: memoryLibraries(world),
    libraryHealth: async () => ({
      folderReadable: true,
      processing: 'ok',
      workerLastSeenAt: new Date().toISOString(),
      uploadsFailed: 0,
      usage: null,
    }),
    config: testConfig,
    checks: okChecks(),
    ...overrides,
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
    suggestions: overrides.suggestions ?? { accept: unavailable, setHidden: unavailable },
    analysis: overrides.analysis ?? {
      service: null,
      progress: unavailable,
      setEnabled: unavailable,
      reanalyze: unavailable,
      similarity: unavailable,
      interpret: unavailable,
    },
    faces: overrides.faces ?? {
      progress: unavailable,
      setEnabled: unavailable,
      people: unavailable,
      crop: unavailable,
      actions: new Proxy({}, { get: () => unavailable }) as never,
    },
    uploads: overrides.uploads ?? {
      db: new Proxy({}, { get: () => unavailable }) as never,
      store: new Proxy({}, { get: () => unavailable }) as never,
      enqueue: unavailable,
    },
    devices: overrides.devices ?? {
      devicePasswords: new Proxy({}, { get: () => unavailable }) as never,
      dav: {
        db: new Proxy({}, { get: () => unavailable }) as never,
        store: new Proxy({}, { get: () => unavailable }) as never,
        verify: async () => null,
        inLibrary: (_grant, fn) => fn(),
        enqueue: unavailable,
      },
    },
    members: overrides.members ?? {
      members: new Proxy({}, { get: () => unavailable }) as never,
      redeem: unavailable,
      publicUrl: TEST_PUBLIC_URL,
    },
    auth: {
      sessions,
      accounts: memoryAccountStore(world),
      oidc,
      cookieSecret: 'test-cookie-secret',
      publicUrl: TEST_PUBLIC_URL,
      inAccount: (_id, fn) => fn(),
      rateLimit: overrides.rateLimit,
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

  /**
   * A signed-in account with `role` in the test library (null: no membership), and its Cookie
   * header value.
   */
  async function signInAs(
    role: MemberRole | null = 'admin',
    opts: { libraryId?: string; email?: string; accountId?: string } = {},
  ) {
    // An existing account id when the stores are the real Postgres ones (test/db).
    const accountId = opts.accountId ?? randomUUID();
    world.accounts.set(accountId, {
      id: accountId,
      email: opts.email ?? `${role ?? 'nobody'}@example.com`,
      name: null,
      disabled: false,
    });
    if (role) world.members.set(`${opts.libraryId ?? TEST_LIBRARY_ID}|${accountId}`, role);
    const { token } = await sessions.create({ accountId });
    return { accountId, cookie: `photos_session=${token}` };
  }

  return { app, sessions, world, oidc, signInAs };
}

/** Extracts "name=value" from a Set-Cookie header, for sending back as a Cookie header. */
export function sessionCookie(res: { cookies: Array<{ name: string; value: string }> }): string {
  const c = res.cookies.find((c) => c.name === 'photos_session');
  if (!c) throw new Error('no session cookie set');
  return `${c.name}=${c.value}`;
}
