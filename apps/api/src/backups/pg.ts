import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Runs pg_dump / pg_restore with the owner connection (DATABASE_ADMIN_URL). The password goes in the
 * environment, not the command line, so it doesn't show in process listings. Archives are
 * streamed through stdin/stdout, so the binaries can run anywhere (PG_BIN_DIR may point at
 * wrappers, e.g. `docker exec` in development).
 */
function connection(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  return { dbname: url.toString(), env: { ...process.env, PGPASSWORD: password } };
}

const bin = (binDir: string, name: string) => (binDir ? path.join(binDir, name) : name);

async function run(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  io: { stdin?: Readable; stdout?: Writable },
): Promise<void> {
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-4000);
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
  const streams: Promise<void>[] = [];
  if (io.stdin) streams.push(pipeline(io.stdin, child.stdin));
  else child.stdin.end();
  if (io.stdout) streams.push(pipeline(child.stdout, io.stdout));
  else child.stdout.resume();

  const [code] = await Promise.all([exited, ...streams]);
  if (code !== 0) {
    throw new Error(
      `${path.basename(command)} exited with ${code}: ${stderr.trim() || 'no output'}`,
    );
  }
}

export function pgDump(databaseUrl: string, binDir: string, out: Writable): Promise<void> {
  const { dbname, env } = connection(databaseUrl);
  // Job queue state (pgboss schema) is transient and not backed up. Neither is the record of
  // generated images: they live in object storage, outside the backup, and are rebuilt (D7.2).
  const args = [
    '--format=custom',
    '--exclude-schema=pgboss',
    '--exclude-table-data=derivatives',
    '--no-owner',
    // Grants name the app's role, which may not exist yet; the migrate step re-applies them.
    '--no-privileges',
    `--dbname=${dbname}`,
  ];
  return run(bin(binDir, 'pg_dump'), args, env, { stdout: out });
}

export function pgRestore(databaseUrl: string, binDir: string, input: Readable): Promise<void> {
  const { dbname, env } = connection(databaseUrl);
  const args = [
    '--clean',
    '--if-exists',
    '--no-owner',
    // Grants name the app's role, which may not exist yet; the migrate step re-applies them.
    '--no-privileges',
    '--single-transaction',
    '--exit-on-error',
    `--dbname=${dbname}`,
  ];
  return run(bin(binDir, 'pg_restore'), args, env, { stdin: input });
}
