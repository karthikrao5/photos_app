import { afterEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password.ts';
import { buildTestApp, FAST_SCRYPT, memoryOwnerStore, sessionCookie } from './helpers.ts';

const PASSWORD = 'correct horse battery';

let app: Awaited<ReturnType<typeof buildTestApp>>['app'] | undefined;
afterEach(async () => app?.close());

async function withOwner(opts: Parameters<typeof buildTestApp>[0] = {}) {
  const built = await buildTestApp({
    owner: memoryOwnerStore(await hashPassword(PASSWORD, FAST_SCRYPT)),
    ...opts,
  });
  app = built.app;
  return built;
}

const login = (password = PASSWORD, headers: Record<string, string> = {}) =>
  app!.inject({ method: 'POST', url: '/api/auth/password/login', payload: { password }, headers });

describe('first-run setup (D9.1)', () => {
  it('reports setup as pending until a password is created, then signs the owner in', async () => {
    ({ app } = await buildTestApp());
    expect((await app.inject('/api/auth/config')).json()).toEqual({
      setupRequired: true,
      setupTokenRequired: false,
      method: { type: 'password' },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/setup',
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'photos_session');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

    expect((await app.inject('/api/auth/config')).json()).toMatchObject({ setupRequired: false });
    const session = await app.inject({
      url: '/api/auth/session',
      headers: { cookie: sessionCookie(res) },
    });
    expect(session.statusCode).toBe(200);
  });

  it('refuses a short password with a readable message', async () => {
    ({ app } = await buildTestApp());
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password/setup',
      payload: { password: 'short' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'Use at least 12 characters' });
  });

  it('cannot be repeated once a password exists', async () => {
    await withOwner();
    const res = await app!.inject({
      method: 'POST',
      url: '/api/auth/password/setup',
      payload: { password: 'another long password' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('login before setup says setup is required', async () => {
    ({ app } = await buildTestApp());
    const res = await login();
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('setup_required');
  });
});

describe('sign-in and sessions', () => {
  it('rejects a wrong password without setting a cookie', async () => {
    await withOwner();
    const res = await login('wrong password!!');
    expect(res.statusCode).toBe(401);
    expect(res.cookies).toHaveLength(0);
  });

  it('owner routes are closed by default and open with a session', async () => {
    await withOwner();
    expect((await app!.inject('/api/auth/session')).statusCode).toBe(401);
    expect((await app!.inject('/api/docs')).statusCode).toBe(401);

    const cookie = sessionCookie(await login());
    expect(
      (await app!.inject({ url: '/api/auth/session', headers: { cookie } })).json(),
    ).toMatchObject({
      kind: 'owner',
    });
  });

  it('an unknown or revoked token is cleared and treated as signed out', async () => {
    await withOwner();
    const res = await app!.inject({
      url: '/api/auth/session',
      headers: { cookie: 'photos_session=not-a-real-token' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.cookies.find((c) => c.name === 'photos_session')?.value).toBe('');
  });

  it('logout ends this device only; logout-all ends every device', async () => {
    const { sessions } = await withOwner();
    const a = sessionCookie(await login());
    const b = sessionCookie(await login());
    const c = sessionCookie(await login());

    await app!.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: a } });
    expect(
      (await app!.inject({ url: '/api/auth/session', headers: { cookie: a } })).statusCode,
    ).toBe(401);
    expect(
      (await app!.inject({ url: '/api/auth/session', headers: { cookie: b } })).statusCode,
    ).toBe(200);

    await app!.inject({ method: 'POST', url: '/api/auth/logout-all', headers: { cookie: b } });
    expect(
      (await app!.inject({ url: '/api/auth/session', headers: { cookie: c } })).statusCode,
    ).toBe(401);
    expect(sessions.all.size).toBe(0);
  });

  it('marks the cookie Secure when the proxy says the request was HTTPS', async () => {
    await withOwner({ trustProxy: true });
    const res = await login(PASSWORD, { 'x-forwarded-proto': 'https' });
    expect(res.cookies.find((c) => c.name === 'photos_session')?.secure).toBe(true);
  });
});

describe('change password', () => {
  it('requires the current password, then signs out other devices', async () => {
    const { owner } = await withOwner();
    const other = sessionCookie(await login());
    const current = sessionCookie(await login());

    const wrong = await app!.inject({
      method: 'POST',
      url: '/api/auth/password/change-password',
      headers: { cookie: current },
      payload: { currentPassword: 'not the password', newPassword: 'a brand new password' },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await app!.inject({
      method: 'POST',
      url: '/api/auth/password/change-password',
      headers: { cookie: current },
      payload: { currentPassword: PASSWORD, newPassword: 'a brand new password' },
    });
    expect(ok.statusCode).toBe(200);
    const fresh = sessionCookie(ok);

    expect(
      (await app!.inject({ url: '/api/auth/session', headers: { cookie: other } })).statusCode,
    ).toBe(401);
    expect(
      (await app!.inject({ url: '/api/auth/session', headers: { cookie: fresh } })).statusCode,
    ).toBe(200);
    expect((await login()).statusCode).toBe(401);
    expect((await login('a brand new password')).statusCode).toBe(200);
    expect(owner.hash).toMatch(/^scrypt\$/);
  });

  it('is not available without a session', async () => {
    await withOwner();
    const res = await app!.inject({
      method: 'POST',
      url: '/api/auth/password/change-password',
      payload: { currentPassword: PASSWORD, newPassword: 'a brand new password' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('abuse protection', () => {
  it('slows down repeated sign-in attempts', async () => {
    await withOwner({ rateLimit: { max: 3, timeWindow: '1 minute' } });
    for (let i = 0; i < 3; i++) expect((await login('wrong password!!')).statusCode).toBe(401);
    const res = await login();
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toBe('rate_limited');
  });

  it('refuses cross-origin writes', async () => {
    await withOwner();
    const evil = await login(PASSWORD, { origin: 'https://evil.example', host: 'photos.lan' });
    expect(evil.statusCode).toBe(403);
    const same = await login(PASSWORD, { origin: 'http://photos.lan', host: 'photos.lan' });
    expect(same.statusCode).toBe(200);
  });

  it('refuses text/plain bodies, which browsers can send cross-site without a preflight', async () => {
    await withOwner();
    const res = await app!.inject({
      method: 'POST',
      url: '/api/auth/password/login',
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.statusCode).toBe(415);
  });
});

describe('password hashing', () => {
  it('stores parameters with the hash and verifies only the right password', async () => {
    const { verifyPassword } = await import('../src/auth/password.ts');
    const hash = await hashPassword(PASSWORD, FAST_SCRYPT);
    expect(hash).toMatch(/^scrypt\$10\$8\$1\$/);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
    expect(await verifyPassword(PASSWORD, 'garbage')).toBe(false);
  });
});
