import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { routeTable } from '../src/app.ts';
import { ROUTE_ROLES } from '../src/auth/route-roles.ts';
import {
  buildTestApp,
  fakeOidc,
  memorySessionStore,
  sessionCookie,
  TEST_LIBRARY_ID,
  unavailableBrowseApi,
} from './helpers.ts';

let app: Awaited<ReturnType<typeof buildTestApp>>['app'] | undefined;
afterEach(async () => app?.close());

const identity = (sub: string, email = `${sub}@example.com`) => ({
  issuer: 'https://idp.test/',
  subject: sub,
  email,
  name: null,
});

/** Runs start → (provider) → callback with `code`, returning the callback's response. */
async function signInThrough(
  built: Awaited<ReturnType<typeof buildTestApp>>,
  code: string,
  opts: { next?: string; state?: string; error?: string } = {},
) {
  const start = await built.app.inject({
    url: `/api/auth/start${opts.next !== undefined ? `?next=${encodeURIComponent(opts.next)}` : ''}`,
  });
  expect(start.statusCode).toBe(302);
  const state = opts.state ?? new URL(start.headers.location as string).searchParams.get('state');
  const flow = start.cookies.find((c) => c.name === 'photos_signin')!;
  const query = opts.error ? `error=${opts.error}&state=${state}` : `code=${code}&state=${state}`;
  return built.app.inject({
    url: `/api/auth/callback?${query}`,
    cookies: { photos_signin: flow.value },
  });
}

describe('sign-in through the identity provider (ADR-0011, D11.1)', () => {
  it('start sends the browser to the provider with a short-lived, signed flow cookie', async () => {
    const built = await buildTestApp();
    app = built.app;
    const res = await app.inject({ url: '/api/auth/start?intent=signup&next=/l/x' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(/^https:\/\/idp\.test\/authorize\?.*intent=signup/);
    const flow = res.cookies.find((c) => c.name === 'photos_signin');
    expect(flow).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/api/auth', maxAge: 600 });
    expect(flow!.value).toContain('.'); // value.signature
  });

  it('the callback creates the account, starts a session and returns to `next`', async () => {
    const built = await buildTestApp();
    app = built.app;
    (built.oidc as ReturnType<typeof fakeOidc>).codes.set('c1', identity('alice'));
    const res = await signInThrough(built, 'c1', { next: '/l/abc/inbox?x=1' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/l/abc/inbox?x=1');
    expect(res.cookies.find((c) => c.name === 'photos_session')).toMatchObject({
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    });
    const me = await app.inject({ url: '/api/me', headers: { cookie: sessionCookie(res) } });
    expect(me.json()).toMatchObject({
      account: { email: 'alice@example.com' },
      libraries: [],
      pending: [],
    });
    expect(built.world.accounts.size).toBe(1);
  });

  it('never redirects off-site, whatever `next` says', async () => {
    const built = await buildTestApp();
    app = built.app;
    const oidc = built.oidc as ReturnType<typeof fakeOidc>;
    for (const [i, next] of [
      '//evil.example',
      'https://evil.example/',
      '/\\evil.example',
    ].entries()) {
      oidc.codes.set(`c${i}`, identity('alice'));
      const res = await signInThrough(built, `c${i}`, { next });
      expect(res.headers.location).toBe('/');
    }
  });

  it('refuses a callback without the flow cookie, or with a forged one', async () => {
    const built = await buildTestApp();
    app = built.app;
    const missing = await app.inject({ url: '/api/auth/callback?code=c&state=s' });
    expect(missing.headers.location).toBe('/signin?error=expired');
    const forged = await app.inject({
      url: '/api/auth/callback?code=c&state=s',
      cookies: {
        photos_signin: Buffer.from(
          JSON.stringify({ state: 's', nonce: 'n', verifier: 'v', next: '/' }),
        ).toString('base64url'),
      },
    });
    expect(forged.headers.location).toBe('/signin?error=expired');
    expect(forged.cookies.find((c) => c.name === 'photos_session')).toBeUndefined();
  });

  it('refuses a state mismatch, an unverified email and a cancelled sign-in, without a session', async () => {
    const built = await buildTestApp();
    app = built.app;
    const oidc = built.oidc as ReturnType<typeof fakeOidc>;
    oidc.codes.set('ok', identity('alice'));
    oidc.codes.set('unverified', { ...identity('bob'), emailVerified: false });

    const cases = [
      [await signInThrough(built, 'ok', { state: 'not-the-state' }), 'failed'],
      [await signInThrough(built, 'unverified', { next: '/x' }), 'email_unverified'],
      [await signInThrough(built, 'ok', { error: 'access_denied' }), 'denied'],
    ] as const;
    for (const [res, error] of cases) {
      expect(res.headers.location).toMatch(new RegExp(`^/signin\\?error=${error}&next=`));
      expect(res.cookies.find((c) => c.name === 'photos_session')).toBeUndefined();
    }
    expect(cases[1][0].headers.location).toBe('/signin?error=email_unverified&next=%2Fx');
    expect(built.world.accounts.size).toBe(0);
  });

  it('a disabled account cannot sign in', async () => {
    const built = await buildTestApp();
    app = built.app;
    const oidc = built.oidc as ReturnType<typeof fakeOidc>;
    oidc.codes.set('c1', identity('alice'));
    oidc.codes.set('c2', identity('alice'));
    await signInThrough(built, 'c1');
    [...built.world.accounts.values()][0]!.disabled = true;
    const res = await signInThrough(built, 'c2');
    expect(res.headers.location).toMatch(/^\/signin\?error=disabled/);
  });
});

describe('sessions and account state (D11.3)', () => {
  it('account routes need a session; an unknown token is cleared', async () => {
    const built = await buildTestApp();
    app = built.app;
    expect((await app.inject('/api/me')).statusCode).toBe(401);
    const res = await app.inject({ url: '/api/me', headers: { cookie: 'photos_session=nope' } });
    expect(res.statusCode).toBe(401);
    expect(res.cookies.find((c) => c.name === 'photos_session')?.value).toBe('');
  });

  it('a disabled account is refused on its next request, and its session ends', async () => {
    const built = await buildTestApp();
    app = built.app;
    const { accountId, cookie } = await built.signInAs('admin');
    expect((await app.inject({ url: '/api/me', headers: { cookie } })).statusCode).toBe(200);
    built.world.accounts.get(accountId)!.disabled = true;
    const { token } = await built.sessions.create({ accountId });
    for (const [url, c] of [
      ['/api/me', cookie],
      ['/api/timeline/index', `photos_session=${token}`],
    ] as const) {
      const res = await app.inject({ url, headers: { cookie: c } });
      expect(res.statusCode).toBe(401);
      expect(res.json().error).toBe('account_disabled');
    }
    expect([...built.sessions.all.values()].some((s) => s.accountId === accountId)).toBe(false);
  });

  it('logout ends this device and points at the provider’s logout; logout-all ends every device of the account only', async () => {
    const sessions = memorySessionStore();
    const built = await buildTestApp({ sessions });
    app = built.app;
    const { accountId } = await built.signInAs('admin');
    const a = `photos_session=${(await sessions.create({ accountId, idToken: 'tok-a' })).token}`;
    const { token } = await sessions.create({ accountId });
    const b = `photos_session=${token}`;
    const other = await built.signInAs('viewer');

    const out = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: a },
    });
    // The session's ID token goes to the provider, which then signs out without asking.
    expect(out.json()).toEqual({
      ok: true,
      redirectTo: 'https://idp.test/logout?id_token_hint=tok-a',
    });
    expect((await app.inject({ url: '/api/me', headers: { cookie: a } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/me', headers: { cookie: b } })).statusCode).toBe(200);

    const { token: t2 } = await sessions.create({ accountId, idToken: 'tok-2' });
    const all = await app.inject({
      method: 'POST',
      url: '/api/auth/logout-all',
      headers: { cookie: `photos_session=${t2}` },
    });
    expect(all.json().redirectTo).toBe('https://idp.test/logout?id_token_hint=tok-2');
    expect((await app.inject({ url: '/api/me', headers: { cookie: b } })).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/api/me', headers: { cookie: other.cookie } })).statusCode,
    ).toBe(200);
  });

  it('marks the session cookie Secure when the proxy says the request was HTTPS', async () => {
    const built = await buildTestApp({ trustProxy: true });
    app = built.app;
    (built.oidc as ReturnType<typeof fakeOidc>).codes.set('c', identity('alice'));
    const start = await app.inject({
      url: '/api/auth/start',
      headers: { 'x-forwarded-proto': 'https' },
    });
    const state = new URL(start.headers.location as string).searchParams.get('state');
    const res = await app.inject({
      url: `/api/auth/callback?code=c&state=${state}`,
      headers: { 'x-forwarded-proto': 'https' },
      cookies: { photos_signin: start.cookies.find((c) => c.name === 'photos_signin')!.value },
    });
    expect(res.cookies.find((c) => c.name === 'photos_session')?.secure).toBe(true);
  });
});

describe('libraries and roles (ADR-0010 D10.3, ADR-0013 D13.1)', () => {
  it('asking for a library leaves it pending, once at a time', async () => {
    const built = await buildTestApp();
    app = built.app;
    const { cookie } = await built.signInAs(null);
    const ask = (name: string) =>
      app!.inject({
        method: 'POST',
        url: '/api/libraries',
        payload: { name },
        headers: { cookie },
      });
    const res = await ask('Family');
    expect(res.statusCode).toBe(201);
    expect((await ask('Another')).json().error).toBe('request_pending');
    const me = (await app.inject({ url: '/api/me', headers: { cookie } })).json();
    expect(me.libraries).toEqual([]);
    expect(me.pending).toMatchObject([{ name: 'Family' }]);
    // A pending library can't be opened, by anyone.
    const lib = await app.inject({ url: `/api/libraries/${res.json().id}`, headers: { cookie } });
    expect(lib.statusCode).toBe(404);
  });

  it('a library you don’t belong to, or that doesn’t exist, is 404', async () => {
    const built = await buildTestApp();
    app = built.app;
    const { cookie } = await built.signInAs(null);
    for (const url of [
      `/api/libraries/${TEST_LIBRARY_ID}`,
      `/api/libraries/${TEST_LIBRARY_ID}/timeline/index`,
      '/api/libraries/00000000-0000-4000-8000-000000000000/timeline/index',
    ]) {
      const res = await app.inject({ url, headers: { cookie } });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'not_found', message: 'Not found.' });
    }
  });

  it('a viewer is refused editor routes and an editor admin routes, with 403', async () => {
    const built = await buildTestApp();
    app = built.app;
    const viewer = await built.signInAs('viewer');
    const editor = await built.signInAs('editor');
    const edit = {
      method: 'POST' as const,
      url: '/api/edits/11111111-2222-4333-8444-555555555555/undo',
    };
    const scan = { method: 'POST' as const, url: '/api/scans' };

    const v = await app.inject({ ...edit, headers: { cookie: viewer.cookie } });
    expect(v.statusCode).toBe(403);
    expect(v.json()).toEqual({
      error: 'forbidden',
      message: 'This needs the editor role in this library.',
    });
    expect((await app.inject({ ...scan, headers: { cookie: editor.cookie } })).statusCode).toBe(
      403,
    );
    const info = await app.inject({
      url: `/api/libraries/${TEST_LIBRARY_ID}`,
      headers: { cookie: viewer.cookie },
    });
    expect(info.json()).toEqual({ id: TEST_LIBRARY_ID, name: 'Test library', role: 'viewer' });
  });

  it('a viewer can download an original, as an attachment (D13.1)', async () => {
    const built = await buildTestApp({
      browse: {
        ...unavailableBrowseApi(),
        original: async () => ({
          ok: true,
          file: {
            libraryId: '00000000-0000-4000-8000-000000000001',
            sourceId: '00000000-0000-4000-8000-000000000000',
            path: '2024/Café.jpg',
            contentHash: 'a'.repeat(64),
            format: 'jpeg',
          },
          size: 3,
          format: 'jpeg',
          hash: 'a'.repeat(64),
        }),
        openOriginal: async () => Readable.from([Buffer.from('abc')]) as never,
      },
    });
    app = built.app;
    const { cookie } = await built.signInAs('viewer');
    const id = '11111111-2222-4333-8444-555555555555';
    const res = await app.inject({
      url: `/api/media/items/${id}/original?download`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('abc');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="Caf_.jpg"; filename*=UTF-8''Caf%C3%A9.jpg`,
    );
  });

  it('every route declares the access route-roles.ts expects', async () => {
    // With sharing on, so the share-code routes are registered too.
    const full = await buildTestApp({
      share: {
        enabled: true,
        invites: new Proxy({}, { get: () => () => Promise.reject(new Error('x')) }) as never,
        sessions: memorySessionStore(),
        browse: unavailableBrowseApi(),
        redeem: async () => null,
      },
    });
    app = full.app;
    await app.ready();
    const actual = Object.fromEntries(
      routeTable(app).map(({ route, access }) => [
        route.startsWith('GET /api/docs') ? 'GET /api/docs*' : route,
        access,
      ]),
    );
    expect(actual).toEqual(ROUTE_ROLES);
  });
});

describe('abuse protection', () => {
  it('slows down repeated sign-in attempts (D11.3)', async () => {
    const built = await buildTestApp({ rateLimit: { max: 3, timeWindow: '1 minute' } });
    app = built.app;
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await app.inject('/api/auth/start')).statusCode);
    expect(codes).toEqual([302, 302, 302, 429]);
  });

  it('refuses cross-origin writes', async () => {
    const built = await buildTestApp();
    app = built.app;
    const { cookie } = await built.signInAs('admin');
    const res = await app.inject({
      method: 'POST',
      url: '/api/libraries',
      payload: { name: 'x' },
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('refuses text/plain bodies, which browsers can send cross-site without a preflight', async () => {
    const built = await buildTestApp();
    app = built.app;
    const { cookie } = await built.signInAs('admin');
    const res = await app.inject({
      method: 'POST',
      url: '/api/libraries',
      payload: '{"name":"x"}',
      headers: { cookie, 'content-type': 'text/plain' },
    });
    expect(res.statusCode).toBe(415);
  });
});
