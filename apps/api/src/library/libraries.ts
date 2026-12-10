import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { libraries } from '../db/schema.ts';

/** Libraries (ADR-0010). Until accounts exist, the single owner sees every approved library. */
export function createLibrariesService(db: Db) {
  return {
    async listOpen() {
      return db
        .select({ id: libraries.id, name: libraries.name })
        .from(libraries)
        .where(eq(libraries.status, 'approved'))
        .orderBy(asc(libraries.createdAt));
    },

    /** Whether a library exists and can be used (approved). */
    async isOpen(id: string): Promise<boolean> {
      const [row] = await db
        .select({ id: libraries.id })
        .from(libraries)
        .where(and(eq(libraries.id, id), eq(libraries.status, 'approved')));
      return !!row;
    },

    /** First-run setup creates the owner's library (until accounts can create their own). */
    async ensureFirst(name = 'Photos'): Promise<void> {
      const [any] = await db.select({ id: libraries.id }).from(libraries).limit(1);
      if (!any) {
        await db.insert(libraries).values({ name, status: 'approved', approvedAt: new Date() });
      }
    },
  };
}

export type LibrariesService = ReturnType<typeof createLibrariesService>;
