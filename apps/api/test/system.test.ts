import { afterEach, describe, expect, it } from 'vitest';
import { collectStatus, type SystemChecks, WORKER_STALE_AFTER_MS } from '../src/system/checks.ts';
import { buildTestApp, FAST_SCRYPT, memoryOwnerStore, sessionCookie } from './helpers.ts';
import { hashPassword } from '../src/auth/password.ts';

const config = { APP_VERSION: 'test', PHOTOS_SOURCE_DIR: '/photos', DATA_DIR: '/data' };
const now = new Date('2026-12-08T12:00:00Z');

function fakeChecks(overrides: Partial<SystemChecks> = {}): SystemChecks {
  return {
    database: async () => ({ status: 'ok', latencyMs: 1 }),
    workerHeartbeat: async () => new Date(now.getTime() - 30_000),
    pathAccess: async (p) => ({ readable: true, writable: p === config.DATA_DIR }),
    backup: async () => ({ state: 'ok', lastSuccessAt: new Date(now.getTime() - 3600_000) }),
    ...overrides,
  };
}

describe('collectStatus', () => {
  it('is ok when every check passes and the source is read-only', async () => {
    const s = await collectStatus(fakeChecks(), config, now);
    expect(s.status).toBe('ok');
    expect(s.source).toMatchObject({ status: 'ok', readable: true, writable: false });
  });

  it('flags a writable source mount (ADR-0002, D2.1)', async () => {
    const s = await collectStatus(
      fakeChecks({ pathAccess: async () => ({ readable: true, writable: true }) }),
      config,
      now,
    );
    expect(s.source.status).toBe('degraded');
    expect(s.status).toBe('degraded');
  });

  it('flags an unavailable source without failing the app', async () => {
    const s = await collectStatus(
      fakeChecks({
        pathAccess: async (p) =>
          p === config.DATA_DIR
            ? { readable: true, writable: true }
            : { readable: false, writable: false },
      }),
      config,
      now,
    );
    expect(s.source.status).toBe('degraded');
    expect(s.storage.status).toBe('ok');
  });

  it('marks the worker stale after missed heartbeats, and missing if it never ran', async () => {
    const stale = await collectStatus(
      fakeChecks({
        workerHeartbeat: async () => new Date(now.getTime() - WORKER_STALE_AFTER_MS - 1),
      }),
      config,
      now,
    );
    expect(stale.worker.status).toBe('degraded');

    const never = await collectStatus(
      fakeChecks({ workerHeartbeat: async () => null }),
      config,
      now,
    );
    expect(never.worker.status).toBe('error');
    expect(never.status).toBe('error');
  });

  it('flags failing backups as an error and missing or overdue backups as degraded', async () => {
    const failing = await collectStatus(
      fakeChecks({ backup: async () => ({ state: 'failing', lastSuccessAt: null }) }),
      config,
      now,
    );
    expect(failing.backup).toMatchObject({ status: 'error', state: 'failing' });
    expect(failing.status).toBe('error');

    for (const state of ['never', 'overdue'] as const) {
      const s = await collectStatus(
        fakeChecks({ backup: async () => ({ state, lastSuccessAt: null }) }),
        config,
        now,
      );
      expect(s.backup.status).toBe('degraded');
    }
  });

  it('reports a database failure', async () => {
    const s = await collectStatus(
      fakeChecks({ database: async () => ({ status: 'error', latencyMs: null, error: 'down' }) }),
      config,
      now,
    );
    expect(s.status).toBe('error');
    expect(s.worker.lastHeartbeatAt).toBeNull();
  });
});

describe('HTTP routes', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'] | undefined;
  afterEach(async () => app?.close());

  async function signedIn(checks: SystemChecks) {
    const owner = memoryOwnerStore(await hashPassword('correct horse battery', FAST_SCRYPT));
    ({ app } = await buildTestApp({ checks, owner }));
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      payload: { password: 'correct horse battery' },
    });
    return { app, cookie: sessionCookie(login) };
  }

  it('GET /api/health is public and touches no dependencies', async () => {
    const fail = () => Promise.reject(new Error('should not be called'));
    ({ app } = await buildTestApp({
      checks: { database: fail, workerHeartbeat: fail, pathAccess: fail, backup: fail },
    }));
    const res = await app.inject('/api/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /api/ready is public and returns 503 when the database is down', async () => {
    ({ app } = await buildTestApp({
      checks: fakeChecks({ database: async () => ({ status: 'error', latencyMs: null }) }),
    }));
    const res = await app.inject('/api/ready');
    expect(res.statusCode).toBe(503);
  });

  it('GET /api/status requires the owner', async () => {
    ({ app } = await buildTestApp({ checks: fakeChecks() }));
    expect((await app.inject('/api/status')).statusCode).toBe(401);
  });

  it('GET /api/status returns the schema-validated status to the owner', async () => {
    const { app, cookie } = await signedIn(fakeChecks());
    const res = await app.inject({ url: '/api/status', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ version: 'test', database: { status: 'ok' } });
  });

  it('serves an OpenAPI document listing the system routes', async () => {
    ({ app } = await buildTestApp({ checks: fakeChecks() }));
    await app.ready();
    const paths = Object.keys(app.swagger().paths ?? {});
    expect(paths).toEqual(expect.arrayContaining(['/api/health', '/api/ready', '/api/status']));
  });
});
