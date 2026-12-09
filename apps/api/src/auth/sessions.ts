import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { invites, sessions } from '../db/schema.ts';

/** A device stays signed in until sign-out or 30 days without use (ADR-0009, D9.1). */
export const SESSION_IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Avoid a write on every request: only extend the session when it was last touched this long ago. */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export type SessionKind = 'owner' | 'viewer';

export interface Session {
  tokenHash: string;
  kind: SessionKind;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  /** Viewer sessions only: the invite they were opened with. */
  inviteId: string | null;
}

export interface SessionStore {
  /** Returns the raw token for the cookie; only its hash is stored. */
  create(
    kind: SessionKind,
    userAgent?: string,
    inviteId?: string,
  ): Promise<{ token: string; session: Session }>;
  /** Looks up a live session and slides its expiry forward (`touched`) when due. */
  resolve(token: string, now?: Date): Promise<{ session: Session; touched: boolean } | null>;
  revoke(token: string): Promise<void>;
  /** "Sign out all devices", and what a password change or reset does. */
  revokeAllOwner(): Promise<void>;
  purgeExpired(now?: Date): Promise<number>;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

export function createSessionStore(db: Db): SessionStore {
  return {
    async create(kind, userAgent, inviteId) {
      if ((kind === 'viewer') !== !!inviteId) throw new Error('viewer sessions need an invite');
      const token = randomBytes(32).toString('base64url');
      const now = new Date();
      const [session] = await db
        .insert(sessions)
        .values({
          tokenHash: hashToken(token),
          kind,
          createdAt: now,
          lastSeenAt: now,
          expiresAt: new Date(now.getTime() + SESSION_IDLE_TTL_MS),
          userAgent: userAgent?.slice(0, 512),
          inviteId: inviteId ?? null,
        })
        .returning();
      return { token, session: session! };
    },

    async resolve(token, now = new Date()) {
      const tokenHash = hashToken(token);
      const [found] = await db
        .select({ session: sessions, inviteExpiresAt: invites.expiresAt })
        .from(sessions)
        .leftJoin(invites, eq(invites.id, sessions.inviteId))
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)));
      if (!found) return null;
      const row = found.session;
      // A viewer's access ends when its invite expires (deletion cascades to the session).
      if (
        row.kind === 'viewer' &&
        (!row.inviteId || (found.inviteExpiresAt && found.inviteExpiresAt <= now))
      ) {
        return null;
      }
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
      await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    },

    async revokeAllOwner() {
      await db.delete(sessions).where(eq(sessions.kind, 'owner'));
    },

    async purgeExpired(now = new Date()) {
      const deleted = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning();
      return deleted.length;
    },
  };
}
