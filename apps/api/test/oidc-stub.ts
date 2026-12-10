import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A minimal OpenID Connect provider for tests (plan M3: Auth0 can't be made to send a bad
 * nonce): discovery, JWKS, and a token endpoint that checks the client secret, the PKCE
 * verifier and the redirect URI, and returns an RS256-signed ID token.
 */
export interface StubClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  /** Overrides the nonce the authorization request asked for. */
  nonce?: string;
}

export interface OidcStub {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /**
   * Plays the provider's login page for an authorization URL from `begin()`: returns the
   * callback URL the browser would be sent to.
   */
  authorize(authorizationUrl: string, claims: StubClaims, opts?: { state?: string }): string;
  close(): Promise<void>;
}

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/** `endSession`: publish an end-session endpoint (RP-initiated logout); Auth0 may not. */
export async function startOidcStub(opts: { endSession?: boolean } = {}): Promise<OidcStub> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
  const clientId = 'test-client';
  const clientSecret = 'test-secret';
  const codes = new Map<
    string,
    { claims: StubClaims; nonce: string; challenge: string; redirectUri: string }
  >();
  let issuer = '';

  const idToken = (claims: StubClaims, nonce: string) => {
    const now = Math.floor(Date.now() / 1000);
    const { nonce: forced, ...rest } = claims;
    const payload = {
      iss: issuer,
      aud: clientId,
      iat: now,
      exp: now + 300,
      nonce: forced ?? nonce,
      ...rest,
    };
    const data = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test' }))}.${b64url(JSON.stringify(payload))}`;
    return `${data}.${b64url(sign('sha256', Buffer.from(data), privateKey))}`;
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}authorize`,
        token_endpoint: `${issuer}oauth/token`,
        jwks_uri: `${issuer}jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        ...(opts.endSession ? { end_session_endpoint: `${issuer}oidc/logout` } : {}),
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/oauth/token' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      const basic = req.headers.authorization?.startsWith('Basic ')
        ? Buffer.from(req.headers.authorization.slice(6), 'base64')
            .toString()
            .split(':')
            .map(decodeURIComponent)
        : [form.get('client_id'), form.get('client_secret')];
      if (basic[0] !== clientId || basic[1] !== clientSecret)
        return json(401, { error: 'invalid_client' });
      const grant = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      if (!grant) return json(400, { error: 'invalid_grant' });
      const verifier = form.get('code_verifier') ?? '';
      if (b64url(createHash('sha256').update(verifier).digest()) !== grant.challenge) {
        return json(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      }
      if (form.get('redirect_uri') !== grant.redirectUri)
        return json(400, { error: 'invalid_grant' });
      return json(200, {
        access_token: randomUUID(),
        token_type: 'Bearer',
        expires_in: 300,
        id_token: idToken(grant.claims, grant.nonce),
      });
    }
    json(404, { error: 'not_found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  return {
    issuer,
    clientId,
    clientSecret,
    authorize(authorizationUrl, claims, opts = {}) {
      const req = new URL(authorizationUrl).searchParams;
      const code = randomUUID();
      codes.set(code, {
        claims,
        nonce: req.get('nonce') ?? '',
        challenge: req.get('code_challenge') ?? '',
        redirectUri: req.get('redirect_uri') ?? '',
      });
      const back = new URL(req.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', opts.state ?? req.get('state') ?? '');
      return back.href;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
