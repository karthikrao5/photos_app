import { randomUUID } from 'node:crypto';
import type { MeResponse } from '@photos/shared';
import { and, asc, eq, TransactionRollbackError } from 'drizzle-orm';
import type pg from 'pg';
import type { Db } from '../db/client.ts';
import { accounts, identities, libraries, memberships } from '../db/schema.ts';
import { scopedDb, withAccount } from '../db/scope.ts';

/** What the identity provider vouched for, from a validated ID token (ADR-0011, D11.1). */
export interface VerifiedIdentity {
  issuer: string;
  subject: string;
  email: string;
  name: string | null;
}

export type SignInResult = { accountId: string; created: boolean } | { disabled: true };

/**
 * Accounts (ADR-0010, D10.2; ADR-0011, D11.1). `identities` is an installation table: the
 * account is found by `(issuer, subject)`, never by email, before any account is known.
 * Account rows are read and written in that account's scope, under row-level security.
 */
export function createAccountStore(pool: pg.Pool, db: Db) {
  const scoped = scopedDb();

  return {
    /**
     * Finds the identity's account, or creates the account and the identity together. The email
     * and name are refreshed from the provider at each sign-in; they never select the account.
     */
    async signIn(id: VerifiedIdentity): Promise<SignInResult> {
      const found = await db
        .select({ accountId: identities.accountId })
        .from(identities)
        .where(and(eq(identities.issuer, id.issuer), eq(identities.subject, id.subject)));
      const existing = found[0]?.accountId;
      if (existing) {
        return withAccount(pool, existing, async () => {
          const [row] = await scoped
            .update(accounts)
            .set({ email: id.email, name: id.name })
            .where(eq(accounts.id, existing))
            .returning({ disabledAt: accounts.disabledAt });
          if (!row || row.disabledAt) return { disabled: true as const };
          return { accountId: existing, created: false };
        });
      }

      const accountId = randomUUID();
      const won = await withAccount(pool, accountId, () =>
        scoped.transaction(async (tx) => {
          await tx.insert(accounts).values({ id: accountId, email: id.email, name: id.name });
          const inserted = await tx
            .insert(identities)
            .values({ issuer: id.issuer, subject: id.subject, accountId })
            .onConflictDoNothing()
            .returning({ accountId: identities.accountId });
          // A concurrent first sign-in of the same identity won: drop this account.
          if (!inserted.length) tx.rollback();
          return true;
        }),
      ).catch((err: unknown) => {
        if (err instanceof TransactionRollbackError) return false;
        throw err;
      });
      return won ? { accountId, created: true } : this.signIn(id);
    },

    /** Null when the account is gone or disabled: every request checks (D11.3). */
    async active(accountId: string): Promise<{ id: string } | null> {
      return withAccount(pool, accountId, async () => {
        const [row] = await scoped
          .select({ id: accounts.id, disabledAt: accounts.disabledAt })
          .from(accounts)
          .where(eq(accounts.id, accountId));
        return row && !row.disabledAt ? { id: row.id } : null;
      });
    },

    /** Runs in the account's scope (set up by the route guard). */
    async me(accountId: string): Promise<MeResponse> {
      const [account] = await scoped
        .select({
          id: accounts.id,
          email: accounts.email,
          name: accounts.name,
          lastLibraryId: accounts.lastLibraryId,
        })
        .from(accounts)
        .where(eq(accounts.id, accountId));
      if (!account) throw new Error('account not found');
      const member = await scoped
        .select({ id: libraries.id, name: libraries.name, role: memberships.role })
        .from(memberships)
        .innerJoin(libraries, eq(libraries.id, memberships.libraryId))
        .where(and(eq(memberships.accountId, accountId), eq(libraries.status, 'approved')))
        .orderBy(asc(memberships.joinedAt), asc(libraries.name));
      const pending = await scoped
        .select({ id: libraries.id, name: libraries.name, createdAt: libraries.createdAt })
        .from(libraries)
        .where(and(eq(libraries.createdByAccountId, accountId), eq(libraries.status, 'pending')))
        .orderBy(asc(libraries.createdAt));
      const { lastLibraryId, ...rest } = account;
      return {
        account: rest,
        libraries: member,
        pending: pending.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
        lastLibraryId: member.some((l) => l.id === lastLibraryId) ? lastLibraryId : null,
      };
    },
  };
}

export type AccountStore = ReturnType<typeof createAccountStore>;
