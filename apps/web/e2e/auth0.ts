import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

/**
 * Test users in the real Auth0 tenant (plan M3): created verified through the Management API,
 * signed in through Universal Login, deleted afterwards. Credentials come from .env.auth0 at
 * the repo root; the Management API ones never reach the app.
 *
 * Every test user's email is photos-test+<run>-<name>@example.com, so a run's users (and
 * leftovers from a crashed run: `pnpm auth0:cleanup`) can be found and deleted.
 */
export const TEST_EMAIL_PREFIX = 'photos-test+';

function env(name: string): string {
  if (!process.env[name]) {
    const file = path.resolve(import.meta.dirname, '../../../.env.auth0');
    if (existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2');
      }
    }
  }
  const v = process.env[name];
  if (!v)
    throw new Error(`${name} is not set: create .env.auth0 (see docs/plan/multi-user-plan.md)`);
  return v;
}

const issuer = () => env('OIDC_ISSUER').replace(/\/$/, '');

let token: { value: string; until: number } | null = null;
async function mgmt(method: string, apiPath: string, body?: unknown): Promise<unknown> {
  if (!token || token.until < Date.now()) {
    const res = await fetch(`${issuer()}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: env('AUTH0_MGMT_CLIENT_ID'),
        client_secret: env('AUTH0_MGMT_CLIENT_SECRET'),
        audience: `${issuer()}/api/v2/`,
      }),
    });
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!data.access_token)
      throw new Error(`Management API token refused: ${data.error ?? res.status}`);
    token = {
      value: data.access_token,
      until: Date.now() + ((data.expires_in ?? 600) - 60) * 1000,
    };
  }
  const res = await fetch(`${issuer()}/api/v2${apiPath}`, {
    method,
    headers: { authorization: `Bearer ${token.value}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok)
    throw new Error(`Management API ${method} ${apiPath}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

export interface TestUser {
  email: string;
  password: string;
  userId?: string;
}

/** A run id for this process: E2E_RUN_ID, or a new one. */
export const runId = () => (process.env.E2E_RUN_ID ??= randomBytes(4).toString('hex'));

/** Meets Auth0's password policies up to "Good". */
const newPassword = () => `Pw-${randomBytes(9).toString('base64url')}-aA1!`;

/** A user name for this run, not yet created. */
export function testUser(name: string): TestUser {
  return { email: `${TEST_EMAIL_PREFIX}${runId()}-${name}@example.com`, password: newPassword() };
}

/** Creates a user whose email is already verified. */
export async function createVerifiedUser(name: string): Promise<TestUser> {
  const user = testUser(name);
  const created = (await mgmt('POST', '/users', {
    connection: 'Username-Password-Authentication',
    email: user.email,
    password: user.password,
    email_verified: true,
    verify_email: false,
  })) as { user_id: string };
  return { ...user, userId: created.user_id };
}

export async function findUsers(
  emailPrefix: string,
): Promise<{ user_id: string; email: string }[]> {
  const q = encodeURIComponent(`email:${JSON.stringify(`${emailPrefix}*`)}`);
  return (await mgmt('GET', `/users?q=${q}&search_engine=v3&per_page=100`)) as {
    user_id: string;
    email: string;
  }[];
}

export async function verifyEmail(email: string): Promise<void> {
  const [user] = (await mgmt('GET', `/users-by-email?email=${encodeURIComponent(email)}`)) as {
    user_id: string;
  }[];
  if (!user) throw new Error(`no Auth0 user ${email}`);
  await mgmt('PATCH', `/users/${encodeURIComponent(user.user_id)}`, { email_verified: true });
}

/** Deletes the users whose email starts with the prefix (default: this run's). */
export async function deleteUsers(
  emailPrefix = `${TEST_EMAIL_PREFIX}${runId()}-`,
): Promise<number> {
  if (!emailPrefix.startsWith(TEST_EMAIL_PREFIX)) throw new Error('only test users are deleted');
  let n = 0;
  for (;;) {
    const users = (await findUsers(emailPrefix)).filter((u) => u.email.startsWith(emailPrefix));
    if (!users.length) return n;
    for (const u of users) {
      await mgmt('DELETE', `/users/${encodeURIComponent(u.user_id)}`);
      n++;
    }
  }
}

/**
 * Completes Universal Login on the page it's showing (the app's /api/auth/start redirected
 * there), and the consent screen Auth0 shows for localhost callbacks. Works for both the
 * login and the signup screens, one-step or identifier-first.
 */
export async function universalLogin(
  page: Page,
  user: TestUser,
  opts: { existing?: boolean } = {},
): Promise<void> {
  const host = new URL(issuer()).host;
  await page.waitForURL((u) => u.host === host, { timeout: 20_000 });
  // An invite link opens the sign-up screen; an existing user follows its "Log in" link.
  if (opts.existing && new URL(page.url()).pathname.includes('/signup')) {
    await page.locator('a[href*="/u/login"]').first().click();
    await page.waitForURL((u) => u.pathname.includes('/login'), { timeout: 20_000 });
  }
  const email = page.locator('input[name="username"], input[name="email"]').first();
  await email.waitFor({ timeout: 20_000 });
  await email.fill(user.email);
  const password = page.locator('input[name="password"]');
  if (!(await password.isVisible())) {
    await page.locator('button[type="submit"][name="action"]').first().click();
    await password.waitFor({ timeout: 20_000 });
  }
  await password.fill(user.password);
  await page.locator('button[type="submit"][name="action"][value="default"]').first().click();
  await acceptConsent(page);
}

/** Accepts Auth0's consent screen if it appears, then waits to be back at the app. */
export async function acceptConsent(page: Page): Promise<void> {
  const host = new URL(issuer()).host;
  const accept = page.locator('button[type="submit"][value="accept"]');
  const back = page.waitForURL((u) => u.host !== host, { timeout: 30_000 });
  const consent = accept.waitFor({ timeout: 30_000 }).then(() => 'consent' as const);
  if ((await Promise.race([back.then(() => 'back' as const), consent])) === 'consent') {
    await accept.click();
    await back;
  }
  consent.catch(() => {});
}
