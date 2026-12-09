import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type FullConfig, request } from '@playwright/test';

export const STATE_FILE = path.join(
  process.env.E2E_OUTPUT_DIR ?? 'test-results',
  'owner-state.json',
);

/** Sign in once for the whole run (sign-in is rate-limited), and share the session. */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]!.use.baseURL!;
  const ctx = await request.newContext({
    baseURL,
    extraHTTPHeaders: { origin: new URL(baseURL).origin },
  });
  const res = await ctx.post('/api/auth/password/login', {
    data: { password: process.env.E2E_PASSWORD ?? 'correct horse battery' },
  });
  if (!res.ok()) throw new Error(`sign-in failed: ${res.status()} ${await res.text()}`);
  mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  await ctx.storageState({ path: STATE_FILE });
  await ctx.dispose();
}
