import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  accounts,
  identities,
  libraries,
  memberships,
  serverActions,
  sessions,
  sources,
} from '../db/schema.ts';

/**
 * Server commands (ADR-0011, D11.2), run as the table owner by whoever runs the server. They
 * work across libraries, so none of them reads a library's photos, metadata, albums or share
 * codes (ADR-0010, D10.5): only library names, account emails and server actions.
 */
export class CommandError extends Error {}

export async function listActions(db: Db, opts: { all?: boolean } = {}) {
  return db
    .select({
      id: serverActions.id,
      kind: serverActions.kind,
      status: serverActions.status,
      libraryId: serverActions.libraryId,
      summary: serverActions.summary,
      createdAt: serverActions.createdAt,
      resolvedAt: serverActions.resolvedAt,
      resolvedBy: serverActions.resolvedBy,
    })
    .from(serverActions)
    .where(opts.all ? undefined : eq(serverActions.status, 'open'))
    .orderBy(asc(serverActions.createdAt));
}

async function resolveLibraryApproval(
  db: Db,
  libraryId: string,
  status: 'done' | 'declined',
  by: string,
) {
  await db
    .update(serverActions)
    .set({ status, resolvedAt: new Date(), resolvedBy: by })
    .where(
      and(
        eq(serverActions.libraryId, libraryId),
        eq(serverActions.kind, 'library_approval'),
        eq(serverActions.status, 'open'),
      ),
    );
}

async function pendingLibrary(db: Db, libraryId: string) {
  const [lib] = await db
    .select({
      id: libraries.id,
      name: libraries.name,
      status: libraries.status,
      createdBy: libraries.createdByAccountId,
      email: accounts.email,
    })
    .from(libraries)
    .leftJoin(accounts, eq(accounts.id, libraries.createdByAccountId))
    .where(eq(libraries.id, libraryId))
    .for('update', { of: libraries });
  if (!lib) throw new CommandError(`No library ${libraryId}.`);
  if (lib.status !== 'pending') throw new CommandError(`Library "${lib.name}" isn't pending.`);
  return lib;
}

/**
 * Approves a pending library (ADR-0010, D10.3): its creator becomes its first admin, it gets
 * the default quota (D10.4), and its server action is done.
 */
export async function approveLibrary(
  db: Db,
  libraryId: string,
  defaultQuota: number | null,
  defaultAllowance: number | null = null,
) {
  return db.transaction(async (tx) => {
    const lib = await pendingLibrary(tx, libraryId);
    if (!lib.createdBy) {
      throw new CommandError(`Library "${lib.name}" has no creator left to make its admin.`);
    }
    await tx
      .update(libraries)
      .set({
        status: 'approved',
        approvedAt: new Date(),
        quotaBytes: defaultQuota,
        analysisAllowance: defaultAllowance,
      })
      .where(eq(libraries.id, libraryId));
    await tx
      .insert(memberships)
      .values({ libraryId, accountId: lib.createdBy, role: 'admin' })
      .onConflictDoNothing();
    // Every library can receive uploads (ADR-0012, D12.1).
    await tx
      .insert(sources)
      .values({ libraryId, kind: 'upload', name: 'Uploads' })
      .onConflictDoNothing();
    await resolveLibraryApproval(tx, libraryId, 'done', 'libraries:approve');
    return { name: lib.name, adminEmail: lib.email };
  });
}

/** Declines a pending library: it's removed, and its creator can ask again (D10.3). */
export async function declineLibrary(db: Db, libraryId: string) {
  return db.transaction(async (tx) => {
    const lib = await pendingLibrary(tx, libraryId);
    await resolveLibraryApproval(tx, libraryId, 'declined', 'libraries:decline');
    await tx.delete(libraries).where(eq(libraries.id, libraryId));
    return { name: lib.name, creatorEmail: lib.email };
  });
}

/** Sets a library's storage quota; null is unlimited (D10.4). */
export async function setQuota(db: Db, libraryId: string, bytes: number | null) {
  const [lib] = await db
    .update(libraries)
    .set({ quotaBytes: bytes })
    .where(eq(libraries.id, libraryId))
    .returning({ name: libraries.name, usedBytes: libraries.usedBytes });
  if (!lib) throw new CommandError(`No library ${libraryId}.`);
  return lib;
}

/** A library's analyses per month (ADR-0015, D15.5); null means unlimited. */
export async function setAnalysisAllowance(db: Db, libraryId: string, count: number | null) {
  const [lib] = await db
    .update(libraries)
    .set({ analysisAllowance: count })
    .where(eq(libraries.id, libraryId))
    .returning({ name: libraries.name });
  if (!lib) throw new CommandError(`No library ${libraryId}.`);
  const used = await db.execute<{ count: number }>(
    sql`select coalesce(sum(count), 0)::int as count from analysis_usage
        where library_id = ${libraryId} and month = date_trunc('month', now() at time zone 'utc')::date`,
  );
  return { name: lib.name, used: used.rows[0]?.count ?? 0 };
}

/** An account by id or email. Emails aren't unique (identities are): ambiguity is an error. */
export async function findAccount(db: Db, emailOrId: string) {
  const isId = /^[0-9a-f-]{36}$/i.test(emailOrId);
  const rows = await db
    .select({ id: accounts.id, email: accounts.email, disabledAt: accounts.disabledAt })
    .from(accounts)
    .where(isId ? eq(accounts.id, emailOrId) : sql`lower(${accounts.email}) = lower(${emailOrId})`)
    .orderBy(desc(accounts.createdAt));
  if (!rows.length) throw new CommandError(`No account ${emailOrId}.`);
  if (rows.length > 1) {
    throw new CommandError(
      `${rows.length} accounts use ${emailOrId}; give one of their ids instead:\n` +
        rows.map((r) => `  ${r.id}`).join('\n'),
    );
  }
  return rows[0]!;
}

/** Disabling ends every session and stops sign-in; re-enabling lets it sign in again (D11.2). */
export async function setAccountDisabled(db: Db, accountId: string, disabled: boolean) {
  await db.transaction(async (tx) => {
    await tx
      .update(accounts)
      .set({ disabledAt: disabled ? new Date() : null })
      .where(eq(accounts.id, accountId));
    if (disabled) await tx.delete(sessions).where(eq(sessions.accountId, accountId));
  });
}

/**
 * Ties an account to a new identity at the provider, replacing its old ones: for a replaced
 * provider, or someone who lost access to theirs (D11.2). Its sessions end.
 */
export async function relinkAccount(db: Db, accountId: string, issuer: string, subject: string) {
  await db.transaction(async (tx) => {
    const [taken] = await tx
      .select({ accountId: identities.accountId })
      .from(identities)
      .where(and(eq(identities.issuer, issuer), eq(identities.subject, subject)));
    if (taken && taken.accountId !== accountId) {
      throw new CommandError(
        `That identity already belongs to account ${taken.accountId}. Disable or relink that one first.`,
      );
    }
    await tx.delete(identities).where(eq(identities.accountId, accountId));
    await tx.insert(identities).values({ issuer, subject, accountId });
    await tx.delete(sessions).where(eq(sessions.accountId, accountId));
  });
}

/** A folder path under the photos root, '/'-separated; null if it leaves the root. */
export function normalizeFolderPath(raw: string): string | null {
  const parts = raw
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

/**
 * Attaches a folder under the photos root to one library as its indexed folder (ADR-0012,
 * D12.1). A folder, or one inside or around it, can't belong to two libraries; a library has at
 * most one. `readable` checks the folder on disk.
 */
export async function attachFolder(
  db: Db,
  libraryId: string,
  rawPath: string,
  readable: (rel: string) => Promise<boolean>,
  /** The uploads folder's name in the photos root: never indexed (ADR-0014, D14.2). */
  uploadsDir = 'Uploads',
) {
  const rel = normalizeFolderPath(rawPath);
  if (rel === null) throw new CommandError('The folder must be inside the photos root.');
  if (rel === uploadsDir || rel.startsWith(`${uploadsDir}/`)) {
    throw new CommandError(
      `"${rel}" is the uploads folder, where uploaded originals are kept: it can't be indexed.`,
    );
  }
  const [lib] = await db
    .select({ name: libraries.name, status: libraries.status })
    .from(libraries)
    .where(eq(libraries.id, libraryId));
  if (!lib) throw new CommandError(`No library ${libraryId}.`);
  if (lib.status !== 'approved')
    throw new CommandError(`Library "${lib.name}" isn't approved yet.`);
  if (!(await readable(rel))) {
    throw new CommandError(`The folder "${rel || '/'}" doesn't exist or can't be read.`);
  }
  const folders = await db
    .select({ libraryId: sources.libraryId, rootPath: sources.rootPath })
    .from(sources)
    .where(eq(sources.kind, 'folder'));
  if (folders.some((f) => f.libraryId === libraryId)) {
    throw new CommandError(`Library "${lib.name}" already has a folder attached.`);
  }
  const overlaps = (a: string, b: string) =>
    a === b || a === '' || b === '' || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  const clash = folders.find((f) => overlaps(f.rootPath!, rel));
  if (clash) {
    throw new CommandError(
      `"${rel || '/'}" overlaps "${clash.rootPath || '/'}", which belongs to another library.`,
    );
  }
  await db.insert(sources).values({
    libraryId,
    kind: 'folder',
    name: rel ? rel.slice(rel.lastIndexOf('/') + 1) : 'Photos folder',
    rootPath: rel,
  });
  return { name: lib.name, path: rel };
}
