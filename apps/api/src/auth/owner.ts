import { eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { owner } from '../db/schema.ts';

export interface OwnerStore {
  getPasswordHash(): Promise<string | null>;
  /** First-run setup: succeeds only if no password exists yet (atomic). */
  setInitialPassword(hash: string): Promise<boolean>;
  changePassword(hash: string): Promise<void>;
  /** Server-side reset (D9.1): clears the password so first-run setup appears again. */
  clearPassword(): Promise<void>;
}

/** `onFirstSetup` runs once the first password is set (it creates the owner's library). */
export function createOwnerStore(db: Db, onFirstSetup?: () => Promise<void>): OwnerStore {
  return {
    async getPasswordHash() {
      const [row] = await db.select({ hash: owner.passwordHash }).from(owner);
      return row?.hash ?? null;
    },

    async setInitialPassword(hash) {
      const inserted = await db
        .insert(owner)
        .values({ id: 1, passwordHash: hash, passwordChangedAt: sql`now()` })
        .onConflictDoUpdate({
          target: owner.id,
          set: { passwordHash: hash, passwordChangedAt: sql`now()` },
          setWhere: isNull(owner.passwordHash),
        })
        .returning({ id: owner.id });
      if (inserted.length === 1) await onFirstSetup?.();
      return inserted.length === 1;
    },

    async changePassword(hash) {
      await db
        .update(owner)
        .set({ passwordHash: hash, passwordChangedAt: sql`now()` })
        .where(eq(owner.id, 1));
    },

    async clearPassword() {
      await db.update(owner).set({ passwordHash: null }).where(eq(owner.id, 1));
    },
  };
}
