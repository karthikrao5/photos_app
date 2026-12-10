import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOidc, type Oidc } from '../src/auth/oidc.ts';
import { buildTestApp, sessionCookie, TEST_PUBLIC_URL } from './helpers.ts';
import { type OidcStub, startOidcStub } from './oidc-stub.ts';

// The real OpenID Connect client (openid-client) against an in-process provider (plan M3).
let stub: OidcStub;
let oidc: Oidc;
beforeAll(async () => {
  stub = await startOidcStub();
  oidc = createOidc({
    issuer: stub.issuer,
    clientId: stub.clientId,
    clientSecret: stub.clientSecret,
    redirectUri: `${TEST_PUBLIC_URL}/api/auth/callback`,
    postLogoutRedirectUri: `${TEST_PUBLIC_URL}/`,
    scopes: 'openid profile email',
    signupParams: { screen_hint: 'signup' },
    allowInsecureRequests: true,
  });
});
afterAll(async () => stub.close());

const alice = { sub: 'auth0|alice', email: 'alice@example.com', email_verified: true };

describe('OpenID Connect sign-in (ADR-0011, D11.1)', () => {
  it('asks for a code with PKCE, state and nonce, and the signup screen for "Create account"', async () => {
    const { url } = await oidc.begin('signup', '/');
    const q = new URL(url).searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('scope')).toBe('openid profile email');
    expect(q.get('screen_hint')).toBe('signup');
    expect(q.get('state')).toBeTruthy();
    expect(q.get('nonce')).toBeTruthy();
    expect(new URL((await oidc.begin('signin', '/')).url).searchParams.has('screen_hint')).toBe(
      false,
    );
  });

  it('accepts a valid response and returns the verified identity', async () => {
    const { url, flow } = await oidc.begin('signin', '/');
    const outcome = await oidc.complete(new URL(stub.authorize(url, alice)), flow);
    expect(outcome).toEqual({
      ok: true,
      identity: {
        issuer: stub.issuer,
        subject: 'auth0|alice',
        email: 'alice@example.com',
        name: null,
      },
      idToken: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/),
    });
  });

  it('rejects a bad state', async () => {
    const { url, flow } = await oidc.begin('signin', '/');
    const back = stub.authorize(url, alice, { state: 'forged' });
    expect(await oidc.complete(new URL(back), flow)).toMatchObject({ ok: false, reason: 'failed' });
  });

  it('rejects a nonce mismatch', async () => {
    const { url, flow } = await oidc.begin('signin', '/');
    const back = stub.authorize(url, { ...alice, nonce: 'replayed' });
    expect(await oidc.complete(new URL(back), flow)).toMatchObject({ ok: false, reason: 'failed' });
  });

  it('rejects a code redeemed with another sign-in’s PKCE verifier', async () => {
    const { url } = await oidc.begin('signin', '/');
    const other = await oidc.begin('signin', '/');
    const back = new URL(stub.authorize(url, alice));
    back.searchParams.set('state', other.flow.state);
    expect(await oidc.complete(back, other.flow)).toMatchObject({ ok: false, reason: 'failed' });
  });

  it('refuses an unverified email, and a missing one', async () => {
    for (const claims of [{ ...alice, email_verified: false }, { sub: 'auth0|noemail' }]) {
      const { url, flow } = await oidc.begin('signin', '/');
      const outcome = await oidc.complete(new URL(stub.authorize(url, claims)), flow);
      expect(outcome).toEqual({ ok: false, reason: 'email_unverified' });
    }
  });

  it('reports a cancelled sign-in as denied', async () => {
    const { flow } = await oidc.begin('signin', '/');
    const back = new URL(
      `${TEST_PUBLIC_URL}/api/auth/callback?error=access_denied&state=${flow.state}`,
    );
    expect(await oidc.complete(back, flow)).toEqual({ ok: false, reason: 'denied' });
  });

  it('logs out at the provider: its end-session endpoint, or Auth0’s /v2/logout', async () => {
    const back = encodeURIComponent(`${TEST_PUBLIC_URL}/`);
    expect(await oidc.logoutUrl('tok')).toBe(
      `${stub.issuer}v2/logout?client_id=test-client&returnTo=${back}`,
    );
    const rp = await startOidcStub({ endSession: true });
    try {
      const withEndSession = createOidc({
        issuer: rp.issuer,
        clientId: rp.clientId,
        clientSecret: rp.clientSecret,
        redirectUri: `${TEST_PUBLIC_URL}/api/auth/callback`,
        postLogoutRedirectUri: `${TEST_PUBLIC_URL}/`,
        scopes: 'openid profile email',
        signupParams: {},
        allowInsecureRequests: true,
      });
      const url = new URL(await withEndSession.logoutUrl('tok'));
      expect(url.href.startsWith(`${rp.issuer}oidc/logout?`)).toBe(true);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: 'test-client',
        post_logout_redirect_uri: `${TEST_PUBLIC_URL}/`,
        id_token_hint: 'tok',
      });
      // Without a token the provider may ask the person to confirm first.
      const bare = new URL(await withEndSession.logoutUrl(null));
      expect(bare.searchParams.has('id_token_hint')).toBe(false);
    } finally {
      await rp.close();
    }
  });

  it('end to end through the app: start, provider, callback, signed in, back at `next`', async () => {
    const built = await buildTestApp({ oidc });
    try {
      const start = await built.app.inject({ url: '/api/auth/start?next=/l/x/inbox' });
      const back = new URL(stub.authorize(start.headers.location as string, alice));
      const res = await built.app.inject({
        url: `${back.pathname}${back.search}`,
        cookies: { photos_signin: start.cookies.find((c) => c.name === 'photos_signin')!.value },
      });
      expect(res.headers.location).toBe('/l/x/inbox');
      const me = await built.app.inject({
        url: '/api/me',
        headers: { cookie: sessionCookie(res) },
      });
      expect(me.json().account.email).toBe('alice@example.com');
    } finally {
      await built.app.close();
    }
  });
});
