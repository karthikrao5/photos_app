import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const STATE_FILE = path.join(
  process.env.E2E_OUTPUT_DIR ?? 'test-results',
  'owner-state.json',
);

/**
 * The session the specs share: an admin of the library under test, signed in through Auth0 by
 * whoever set up that library (scripts/smoke.sh: `node e2e/auth0-cli.ts signin`), passed in
 * E2E_STATE_FILE.
 */
export default function globalSetup() {
  const from = process.env.E2E_STATE_FILE;
  if (!from) {
    throw new Error(
      'E2E_STATE_FILE is not set: sign in an admin of the library first (node e2e/auth0-cli.ts signin ...).',
    );
  }
  mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  copyFileSync(from, STATE_FILE);
}
