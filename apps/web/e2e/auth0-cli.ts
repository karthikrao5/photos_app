/**
 * Auth0 test users from the shell (scripts/smoke.sh), with E2E_RUN_ID naming the run:
 *   node e2e/auth0-cli.ts signin <base-url> <name> <state.json> <curl-jar>
 *     creates a verified user, signs in through Universal Login, writes the session as
 *     Playwright storage state and as a curl cookie jar, and prints the user's email. With
 *     E2E_USER_FILE, the user is kept in that file and signed in again on the next call.
 *   node e2e/auth0-cli.ts cleanup [<email-prefix>]
 *     deletes this run's users (E2E_RUN_ID), or every test user with no run id given
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import {
  createVerifiedUser,
  deleteUsers,
  TEST_EMAIL_PREFIX,
  type TestUser,
  universalLogin,
} from './auth0.ts';

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'signin') {
  const [base, name, statePath, jarPath] = args;
  if (!base || !name || !statePath || !jarPath)
    throw new Error('usage: signin <base> <name> <state> <jar>');
  const file = process.env.E2E_USER_FILE;
  let user: TestUser;
  if (file && existsSync(file)) {
    user = JSON.parse(readFileSync(file, 'utf8')) as TestUser;
  } else {
    user = await createVerifiedUser(name);
    if (file) writeFileSync(file, JSON.stringify(user), { mode: 0o600 });
  }
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: base });
    const page = await context.newPage();
    // Chromium aborts a load with ERR_NETWORK_CHANGED while Docker is still adding the
    // stack's network interfaces; that one error is worth another try.
    for (let attempt = 1; ; attempt++) {
      try {
        await page.goto('/api/auth/start?next=/');
        break;
      } catch (err) {
        if (attempt >= 5 || !String(err).includes('ERR_NETWORK_CHANGED')) throw err;
        await page.waitForTimeout(2000);
      }
    }
    await universalLogin(page, user);
    // `/` opens the account's library, or /welcome when it has none yet.
    await page.waitForURL((u) => u.origin === base && u.pathname !== '/', { timeout: 30_000 });
    const state = await context.storageState({ path: statePath });
    const host = new URL(base).hostname;
    const jar = state.cookies
      .filter((c) => c.domain.replace(/^\./, '') === host)
      .map((c) =>
        [
          c.domain,
          'FALSE',
          c.path,
          c.secure ? 'TRUE' : 'FALSE',
          Math.max(0, Math.round(c.expires)),
          c.name,
          c.value,
        ].join('\t'),
      );
    writeFileSync(jarPath, `# Netscape HTTP Cookie File\n${jar.join('\n')}\n`);
    console.log(user.email);
  } finally {
    await browser.close();
  }
} else if (cmd === 'cleanup') {
  const prefix =
    args[0] ??
    (process.env.E2E_RUN_ID ? `${TEST_EMAIL_PREFIX}${process.env.E2E_RUN_ID}-` : TEST_EMAIL_PREFIX);
  console.log(`deleted ${await deleteUsers(prefix)} test user(s)`);
} else {
  throw new Error('commands: signin, cleanup');
}
