import { sql } from 'drizzle-orm';
import type { Db } from './client.ts';

/**
 * The API and worker connect as a separate role (ADR-0010, D10.5): it owns no tables and can't
 * bypass row-level security, so every tenant query is limited to one library. Run by the
 * migrate step, as the table owner, after the migrations.
 *
 * - With `password`, the role is created (or its password reset). Without it the role must
 *   already exist, e.g. created by the operator of a managed database.
 * - Grants are re-applied every time, so tables added by later migrations are covered.
 * - It may insert server actions but never read or change them (D11.2).
 * - The role owns the pg-boss schema, so pg-boss can create its own queue tables.
 */
export async function ensureAppRole(
  db: Db,
  opts: { role: string; password?: string },
): Promise<void> {
  const role = sql.identifier(opts.role);
  if (opts.password) {
    const exists = await db.execute(sql`select 1 from pg_roles where rolname = ${opts.role}`);
    const verb = exists.rows.length ? sql`alter role` : sql`create role`;
    // Passwords can't be bound parameters in DDL; quote_literal via format() keeps it safe.
    const { rows } = await db.execute<{ q: string }>(
      sql`select format('%L', ${opts.password}::text) as q`,
    );
    await db.execute(
      sql`${verb} ${role} with login nosuperuser nobypassrls nocreatedb nocreaterole password ${sql.raw(rows[0]!.q)}`,
    );
  }
  const found = await db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
    sql`select rolsuper, rolbypassrls from pg_roles where rolname = ${opts.role}`,
  );
  const r = found.rows[0];
  if (!r) {
    throw new Error(
      `database role "${opts.role}" doesn't exist: set APP_DB_PASSWORD so it's created, or create it yourself`,
    );
  }
  if (r.rolsuper || r.rolbypassrls) {
    throw new Error(
      `database role "${opts.role}" can bypass row-level security; it must be NOSUPERUSER NOBYPASSRLS`,
    );
  }
  await db.execute(sql`grant usage on schema public to ${role}`);
  await db.execute(
    sql`grant select, insert, update, delete on all tables in schema public to ${role}`,
  );
  await db.execute(sql`grant usage, select on all sequences in schema public to ${role}`);
  // Server actions (ADR-0011, D11.2): the app raises them, only server commands read them.
  await db.execute(sql`revoke select, update, delete on server_actions from ${role}`);
  // Place names (ADR-0016, D16.3) are shared reference data: the app reads them; only the
  // migrate step and server commands load them.
  await db.execute(sql`revoke insert, update, delete on places from ${role}`);
  await db.execute(sql`grant execute on all functions in schema public to ${role}`);
  await db.execute(sql`create schema if not exists pgboss authorization ${role}`);
  await db.execute(sql`alter schema pgboss owner to ${role}`);
}

/** The user name in a postgres:// URL. */
export function roleFromUrl(url: string): string {
  return decodeURIComponent(new URL(url).username);
}
