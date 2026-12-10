import type { MemberRole } from '@photos/shared';
import { and, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../db/client.ts';
import { accounts, libraries, memberships, serverActions } from '../db/schema.ts';

export class LibraryRequestPendingError extends Error {
  constructor() {
    super('You already have a library waiting for approval.');
  }
}

/**
 * Libraries (ADR-0010). `db` is the scoped connection (src/db/scope.ts): row-level security
 * shows an account its own libraries and requests, and a library scope its own library.
 */
export function createLibrariesService(db: Db) {
  return {
    /**
     * In a library scope: whether the account may use the library, and its role there. Null
     * role means not a member, or the library isn't approved: answered as 404 (D10.5).
     */
    async access(
      libraryId: string,
      accountId: string,
    ): Promise<{ active: boolean; role: MemberRole | null }> {
      const lib = alias(libraries, 'lib');
      const [row] = await db
        .select({ disabledAt: accounts.disabledAt, role: memberships.role, status: lib.status })
        .from(accounts)
        .leftJoin(
          memberships,
          and(eq(memberships.accountId, accounts.id), eq(memberships.libraryId, libraryId)),
        )
        .leftJoin(lib, eq(lib.id, memberships.libraryId))
        .where(eq(accounts.id, accountId));
      if (!row || row.disabledAt) return { active: false, role: null };
      return { active: true, role: row.status === 'approved' ? row.role : null };
    },

    /** In a library scope: the library, remembered as the account's last one. */
    async open(libraryId: string, accountId: string) {
      const [row] = await db
        .select({ id: libraries.id, name: libraries.name })
        .from(libraries)
        .where(eq(libraries.id, libraryId));
      await db
        .update(accounts)
        .set({ lastLibraryId: libraryId })
        .where(and(eq(accounts.id, accountId), lastLibraryDiffers(libraryId)));
      return row!;
    },

    /**
     * In the account's scope: asks for a new library (D10.3). It stays pending, holding nothing,
     * until approved with a server command; the request is raised as a server action (D11.2).
     */
    async request(accountId: string, name: string): Promise<{ id: string; name: string }> {
      return db.transaction(async (tx) => {
        const [pending] = await tx
          .select({ id: libraries.id })
          .from(libraries)
          .where(and(eq(libraries.createdByAccountId, accountId), eq(libraries.status, 'pending')));
        if (pending) throw new LibraryRequestPendingError();
        const [account] = await tx
          .select({ email: accounts.email })
          .from(accounts)
          .where(eq(accounts.id, accountId));
        const [created] = await tx
          .insert(libraries)
          .values({ name, status: 'pending', createdByAccountId: accountId })
          .returning({ id: libraries.id, name: libraries.name });
        // The app may insert server actions but never read them back: no `returning`.
        await tx.insert(serverActions).values({
          kind: 'library_approval',
          libraryId: created!.id,
          summary: `Library "${name}" requested by ${account?.email ?? 'an unknown account'}`,
        });
        return created!;
      });
    },
  };
}

/** `last_library_id is distinct from $id`: skip the write when nothing changes. */
function lastLibraryDiffers(libraryId: string) {
  return sql`${accounts.lastLibraryId} is distinct from ${libraryId}::uuid`;
}

export type LibrariesService = ReturnType<typeof createLibrariesService>;
