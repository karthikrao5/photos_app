import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { Db } from './client.ts';
import * as schema from './schema.ts';

/**
 * Library scope (ADR-0010, D10.5). Work for one library runs on a pooled connection whose
 * session settings name that library; row-level security (migration rls) then hides every
 * other library's rows from it, and new rows default to it. The scope is a connection, not a
 * transaction, so long jobs (a scan can run for hours) keep their own short transactions.
 */
interface Scope {
  db: Db;
  /** Null in an account scope (withAccount): tenant tables then look empty. */
  libraryId: string | null;
  accountId: string | null;
  pool: pg.Pool;
}

const storage = new AsyncLocalStorage<Scope>();

export class NoLibraryScopeError extends Error {
  constructor() {
    super('library data was accessed outside a library scope');
  }
}

export function currentScope(): Scope | undefined {
  return storage.getStore();
}

/** The library the current request or job works on. Throws outside a library scope. */
export function currentLibraryId(): string {
  const scope = storage.getStore();
  if (!scope?.libraryId) throw new NoLibraryScopeError();
  return scope.libraryId;
}

/** The signed-in account of the current scope, if any. */
export function currentAccountId(): string | null {
  return storage.getStore()?.accountId ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/**
 * Runs `fn` with a connection scoped to `libraryId`. Nested calls for the same library reuse
 * the scope; a nested call for another library is a bug and throws.
 */
export async function withLibrary<T>(
  pool: pg.Pool,
  libraryId: string,
  accountId: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  if (!isUuid(libraryId)) throw new Error(`not a library id: ${libraryId}`);
  const existing = storage.getStore();
  if (existing) {
    if (existing.libraryId === libraryId) return fn();
    throw new Error('a library scope cannot contain another library scope');
  }
  return openScope(pool, libraryId, accountId, fn);
}

/**
 * Runs `fn` with a connection scoped to an account and no library (ADR-0011): it sees that
 * account, its memberships and the libraries it belongs to or asked for, and no library
 * contents. Inside a scope of the same account, reuses it.
 */
export async function withAccount<T>(
  pool: pg.Pool,
  accountId: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!isUuid(accountId)) throw new Error(`not an account id: ${accountId}`);
  const existing = storage.getStore();
  if (existing) {
    if (existing.accountId === accountId) return fn();
    throw new Error('a scope cannot contain another account scope');
  }
  return openScope(pool, null, accountId, fn);
}

async function openScope<T>(
  pool: pg.Pool,
  libraryId: string | null,
  accountId: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query(
      `select set_config('app.library_id', $1, false), set_config('app.account_id', $2, false)`,
      [libraryId ?? '', accountId ?? ''],
    );
    const db: Db = drizzle({ client, schema, casing: 'snake_case' });
    return await storage.run({ db, libraryId, accountId, pool }, fn);
  } finally {
    // Never hand a connection back to the pool still scoped to this library.
    try {
      await client.query(`reset app.library_id; reset app.account_id`);
    } catch (err) {
      broken = err as Error;
    }
    client.release(broken);
  }
}

/**
 * Runs `fn` outside the current scope, so it can open a scope of its own: redeeming a library
 * invite starts in the account's scope and joins in the invite's library.
 */
export function outsideScope<T>(fn: () => Promise<T>): Promise<T> {
  return storage.exit(fn);
}

/**
 * Runs independent queries of the current library at the same time: the first on the scope's
 * own connection, the others on sibling connections set to the same library. (One connection
 * runs its queries one after another, so `Promise.all` alone would add their times up.)
 */
export async function inParallel<T extends unknown[]>(
  ...fns: { [K in keyof T]: () => Promise<T[K]> }
): Promise<T> {
  const scope = storage.getStore();
  if (!scope?.libraryId) throw new NoLibraryScopeError();
  const { pool, libraryId, accountId } = scope;
  const [first, ...rest] = fns;
  const sibling = <R>(fn: () => Promise<R>) =>
    storage.exit(() => withLibrary(pool, libraryId, accountId, fn));
  return (await Promise.all([first!(), ...rest.map(sibling)])) as T;
}

/**
 * `inParallel` in a library scope; plain `Promise.all` for a `Db` that isn't scoped (the owner
 * connection in tests and server commands).
 */
export function parallel<T extends unknown[]>(
  ...fns: { [K in keyof T]: () => Promise<T[K]> }
): Promise<T> {
  if (storage.getStore()?.libraryId) return inParallel<T>(...fns);
  return Promise.all(fns.map((fn) => fn())) as Promise<T>;
}

/**
 * Runs `fn` on a connection that may read the share invite whose code hashes to `codeHash`,
 * before its library is known (policy invite_code_lookup).
 */
export async function withCodeLookup<T>(
  pool: pg.Pool,
  codeHash: string,
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query(`select set_config('app.code_hash', $1, false)`, [codeHash]);
    return await fn(drizzle({ client, schema, casing: 'snake_case' }) as Db);
  } finally {
    try {
      await client.query(`reset app.code_hash`);
    } catch (err) {
      broken = err as Error;
    }
    client.release(broken);
  }
}

/**
 * A `Db` that always means "the current library's connection". Services that work on library
 * data are built once with this and need no other change; using it outside a scope throws
 * rather than quietly running unscoped.
 */
export function scopedDb(): Db {
  return new Proxy({} as Db, {
    get(_target, prop) {
      const scope = storage.getStore();
      if (!scope) throw new NoLibraryScopeError();
      const value = Reflect.get(scope.db, prop, scope.db);
      return typeof value === 'function' ? value.bind(scope.db) : value;
    },
  });
}
