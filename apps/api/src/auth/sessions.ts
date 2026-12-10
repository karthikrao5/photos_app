import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { sessions } from '../db/schema.ts';

/** A device stays signed in until sign-out or 30 days without use (ADR-0011, D11.3). */
export const SESSION_IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Avoid a write on every request: only extend the session when it was last touched this long ago. */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export type SessionKind = 'account' | 'viewer';

export interface Session {
  tokenHash: string;
  kind: SessionKind;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  /** Account sessions only: whose. */
  accountId: string | null;
  /** Viewer sessions only: the invite they were opened with. */
  inviteId: string | null;
  /** Viewer sessions only: the invite's library, so requests can be scoped to it. */
  libraryId: string | null;
  /** Account sessions: the provider's ID token, for signing out at the provider. */
  idToken: string | null;
}

export interface SessionStore {
  /** Returns the raw token for the cookie; only its hash is stored. */
  create(
    owner: { accountId: string; idToken?: string } | { inviteId: string; libraryId: string },
    userAgent?: string,
  ): Promise<{ token: string; session: Session }>;
  /** Looks up a live session and slides its expiry forward (`touched`) when due. */
  resolve(token: string, now?: Date): Promise<{ session: Session; touched: boolean } | null>;
  /** Ends the session; returns its ID token, if any, for signing out at the provider. */
  revoke(token: string): Promise<string | null>;
  /** "Sign out all devices" (D11.3), and what disabling an account does (D11.2). */
  revokeAllForAccount(accountId: string): Promise<void>;
  purgeExpired(now?: Date): Promise<number>;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

export function createSessionStore(db: Db): SessionStore {
  return {
    async create(owner, userAgent) {
      const account = 'accountId' in owner ? owner : null;
      const viewer = 'inviteId' in owner ? owner : null;
      const token = randomBytes(32).toString('base64url');
      const now = new Date();
      const [session] = await db
        .insert(sessions)
        .values({
          tokenHash: hashToken(token),
          kind: account ? 'account' : 'viewer',
          createdAt: now,
          lastSeenAt: now,
          expiresAt: new Date(now.getTime() + SESSION_IDLE_TTL_MS),
          userAgent: userAgent?.slice(0, 512),
          accountId: account?.accountId ?? null,
          inviteId: viewer?.inviteId ?? null,
          libraryId: viewer?.libraryId ?? null,
          idToken: account?.idToken ?? null,
        })
        .returning();
      return { token, session: session! };
    },

    async resolve(token, now = new Date()) {
      const tokenHash = hashToken(token);
      const [row] = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)));
      if (!row) return null;
      // Invites live in their library, so whether a viewer's invite is still active is checked
      // in that library's scope, on every viewer request (app.ts). Deletion cascades here.
      if (row.kind === 'viewer' && (!row.inviteId || !row.libraryId)) return null;
      if (row.kind === 'account' && !row.accountId) return null;
      if (now.getTime() - row.lastSeenAt.getTime() < TOUCH_INTERVAL_MS) {
        return { session: row, touched: false };
      }
      const expiresAt = new Date(now.getTime() + SESSION_IDLE_TTL_MS);
      await db
        .update(sessions)
        .set({ lastSeenAt: now, expiresAt })
        .where(eq(sessions.tokenHash, tokenHash));
      return { session: { ...row, lastSeenAt: now, expiresAt }, touched: true };
    },

    async revoke(token) {
      const [row] = await db
        .delete(sessions)
        .where(eq(sessions.tokenHash, hashToken(token)))
        .returning({ idToken: sessions.idToken });
      return row?.idToken ?? null;
    },

    async revokeAllForAccount(accountId) {
      await db.delete(sessions).where(eq(sessions.accountId, accountId));
    },

    async purgeExpired(now = new Date()) {
      const deleted = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning();
      return deleted.length;
    },
  };
}
