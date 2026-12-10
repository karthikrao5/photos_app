import path from 'node:path';
import { createOwnerStore } from './auth/owner.ts';
import { createSessionStore } from './auth/sessions.ts';
import { forgetGeneratedImages, isLibraryEmpty, restoreBackup } from './backups/service.ts';
import { adminDatabaseUrl, type Config, loadConfig } from './config.ts';
import { createDb, type Db } from './db/client.ts';
import { runMigrations } from './db/migrations.ts';

// Server-side admin commands. Run inside a container, e.g.
//   docker compose exec api node dist/cli.js reset-owner-password
interface Command {
  usage: string;
  help: string;
  run(ctx: { db: Db; config: Config; args: string[] }): Promise<void>;
}

const commands: Record<string, Command> = {
  'reset-owner-password': {
    usage: 'reset-owner-password',
    help: 'Clear the owner password and sign out every device; the next visit shows first-run setup (ADR-0009, D9.1).',
    async run({ db }) {
      await createOwnerStore(db).clearPassword();
      await createSessionStore(db).revokeAllOwner();
      console.log('Owner password cleared and all owner sessions signed out.');
      console.log('Open the app to create a new password.');
    },
  },
  'restore-backup': {
    usage: 'restore-backup <file> [--force]',
    help: 'Restore a backup over this database, then apply migrations (ADR-0007, D7.1). Refuses if the library already has data, unless --force. See docs/operations/restore.md.',
    async run({ db, config, args }) {
      const file = args.find((a) => !a.startsWith('--'));
      if (!file) throw new Error('Usage: restore-backup <file> [--force]');
      const force = args.includes('--force');
      if (!force && !(await isLibraryEmpty(db))) {
        throw new Error(
          'This database already holds library data. Restoring would replace it.\n' +
            'Re-run with --force if that is what you want.',
        );
      }
      console.log(`Restoring ${path.basename(file)} …`);
      await restoreBackup(config, file);
      await runMigrations(db);
      await forgetGeneratedImages(db);
      console.log(
        'Restore complete. Start the api and worker; thumbnails regenerate on the next scan.',
      );
    },
  },
};

const [name, ...args] = process.argv.slice(2);
const command = name ? commands[name] : undefined;
if (!command) {
  console.log('Usage: node dist/cli.js <command>\n');
  for (const c of Object.values(commands)) console.log(`  ${c.usage}\n      ${c.help}\n`);
  process.exit(name ? 1 : 0);
}

const config = loadConfig();
// Server commands run as the table owner: they work across libraries (ADR-0011, D11.2).
const { db, pool } = createDb(adminDatabaseUrl(config));
try {
  await command.run({ db, config, args });
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
