import * as client from 'openid-client';
import type { VerifiedIdentity } from './accounts.ts';

/**
 * Sign-in through an OpenID Connect provider (ADR-0011, D11.1): authorization code with PKCE,
 * a state and a nonce. Generic OpenID Connect; Auth0 is what it's tested against (plan M3).
 */
export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** `${PUBLIC_URL}/api/auth/callback` */
  redirectUri: string;
  /** `${PUBLIC_URL}/` */
  postLogoutRedirectUri: string;
  scopes: string;
  /** Extra authorization parameters for "Create account", e.g. Auth0's screen_hint=signup. */
  signupParams: Record<string, string>;
  /** Tests only: an http:// stub provider. */
  allowInsecureRequests?: boolean;
}

/** What the browser carries between start and callback, in a signed cookie. */
export interface SignInFlow {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
}

export type CallbackOutcome =
  | { ok: true; identity: VerifiedIdentity; idToken: string }
  /** The provider hasn't verified the email address yet (D11.1). */
  | { ok: false; reason: 'email_unverified' }
  /** The person cancelled, or the provider refused. */
  | { ok: false; reason: 'denied' }
  /** Anything that doesn't validate: state, nonce, code, token. */
  | { ok: false; reason: 'failed'; detail: string };

export interface Oidc {
  begin(intent: 'signin' | 'signup', next: string): Promise<{ url: string; flow: SignInFlow }>;
  /** `callbackUrl` is the URL the provider redirected the browser to. */
  complete(callbackUrl: URL, flow: SignInFlow): Promise<CallbackOutcome>;
  /**
   * Where the browser goes after the app session ends, to end the provider's session too.
   * `idToken` (from sign-in) lets the provider skip asking "sign out?".
   */
  logoutUrl(idToken?: string | null): Promise<string>;
}

export function createOidc(settings: OidcSettings): Oidc {
  let discovered: Promise<client.Configuration> | null = null;
  // Discovered on first use and kept; a failure (provider unreachable) is retried next time.
  const config = () =>
    (discovered ??= client
      .discovery(
        new URL(settings.issuer),
        settings.clientId,
        settings.clientSecret,
        undefined,
        settings.allowInsecureRequests ? { execute: [client.allowInsecureRequests] } : undefined,
      )
      .catch((err: unknown) => {
        discovered = null;
        throw err;
      }));

  return {
    async begin(intent, next) {
      const c = await config();
      const flow: SignInFlow = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier: client.randomPKCECodeVerifier(),
        next,
      };
      const url = client.buildAuthorizationUrl(c, {
        redirect_uri: settings.redirectUri,
        scope: settings.scopes,
        response_type: 'code',
        code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
        code_challenge_method: 'S256',
        state: flow.state,
        nonce: flow.nonce,
        ...(intent === 'signup' ? settings.signupParams : {}),
      });
      return { url: url.href, flow };
    },

    async complete(callbackUrl, flow) {
      const error = callbackUrl.searchParams.get('error');
      if (error) {
        return error === 'access_denied' || error === 'login_required'
          ? { ok: false, reason: 'denied' }
          : { ok: false, reason: 'failed', detail: `provider error: ${error}` };
      }
      const c = await config();
      let claims: client.IDToken | undefined;
      let idToken: string | undefined;
      try {
        const tokens = await client.authorizationCodeGrant(c, callbackUrl, {
          pkceCodeVerifier: flow.verifier,
          expectedState: flow.state,
          expectedNonce: flow.nonce,
          idTokenExpected: true,
        });
        claims = tokens.claims();
        idToken = tokens.id_token;
      } catch (err) {
        return { ok: false, reason: 'failed', detail: (err as Error).message };
      }
      if (!claims || !idToken) return { ok: false, reason: 'failed', detail: 'no ID token' };
      const email = typeof claims.email === 'string' ? claims.email.trim() : '';
      if (!email || claims.email_verified !== true) {
        return { ok: false, reason: 'email_unverified' };
      }
      return {
        ok: true,
        identity: {
          issuer: claims.iss,
          subject: claims.sub,
          email,
          name: typeof claims.name === 'string' && claims.name !== email ? claims.name : null,
        },
        idToken,
      };
    },

    async logoutUrl(idToken) {
      const c = await config();
      if (c.serverMetadata().end_session_endpoint) {
        return client.buildEndSessionUrl(c, {
          client_id: settings.clientId,
          post_logout_redirect_uri: settings.postLogoutRedirectUri,
          ...(idToken ? { id_token_hint: idToken } : {}),
        }).href;
      }
      // Auth0 tenants without RP-initiated logout publish no end_session_endpoint.
      const url = new URL('v2/logout', c.serverMetadata().issuer);
      url.searchParams.set('client_id', settings.clientId);
      url.searchParams.set('returnTo', settings.postLogoutRedirectUri);
      return url.href;
    },
  };
}

/** `screen_hint=signup&x=y` → `{ screen_hint: 'signup', x: 'y' }`. */
export function parseParams(value: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(value));
}
