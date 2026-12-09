import { createOwnerStore } from './auth/owner.ts';
import { createSessionStore } from './auth/sessions.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db/client.ts';

// Server-side admin commands. Run inside the API container, e.g.
//   docker compose exec api node dist/cli.js reset-owner-password
const commands: Record<
  string,
  { help: string; run: (db: ReturnType<typeof createDb>['db']) => Promise<void> }
> = {
  'reset-owner-password': {
    help: 'Clear the owner password and sign out every device; the next visit shows first-run setup (ADR-0009, D9.1).',
    async run(db) {
      await createOwnerStore(db).clearPassword();
      await createSessionStore(db).revokeAllOwner();
      console.log('Owner password cleared and all owner sessions signed out.');
      console.log('Open the app to create a new password.');
    },
  },
};

const name = process.argv[2];
const command = name ? commands[name] : undefined;
if (!command) {
  console.log('Usage: node dist/cli.js <command>\n');
  for (const [n, c] of Object.entries(commands)) console.log(`  ${n}\n      ${c.help}`);
  process.exit(name ? 1 : 0);
}

const { db, pool } = createDb(loadConfig().DATABASE_URL);
try {
  await command.run(db);
} finally {
  await pool.end();
}
