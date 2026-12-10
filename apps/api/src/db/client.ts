import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export function createDb(databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  // An idle connection dropped by the server (restart, failover) emits 'error' on the pool;
  // without a listener that would crash the process. The pool reconnects on next use.
  pool.on('error', (err: Error & { code?: string }) => {
    console.error(`[db] idle connection error: ${err.code ?? ''} ${err.message}`);
  });
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return { db, pool };
}

/** A database handle: the pool, or one library-scoped connection (src/db/scope.ts). */
export type Db = NodePgDatabase<typeof schema>;
