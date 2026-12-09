import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/**
 * Small key/value store for instance-level state (worker heartbeat, and later
 * last scan / last backup results). Not for curated metadata.
 */
export const appMeta = pgTable('app_meta', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * The single owner (ADR-0001, D1.1; ADR-0009). At most one row, enforced by the id check.
 * `passwordHash` is null until first-run setup, or when sign-in is delegated to an external IdP.
 */
export const owner = pgTable(
  'owner',
  {
    id: smallint().primaryKey().default(1),
    passwordHash: text(),
    passwordChangedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('owner_singleton', sql`${t.id} = 1`)],
);

/**
 * App-owned sessions, whatever method established them (ADR-0009, D9.1–D9.2). The cookie holds
 * a random token; only its SHA-256 is stored, so a database leak doesn't hand out sessions.
 * `kind` leaves room for viewer sessions tied to an invite code (D9.3–D9.5).
 */
export const sessionKind = pgEnum('session_kind', ['owner', 'viewer']);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    kind: sessionKind().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    userAgent: text(),
  },
  (t) => [index().on(t.kind), index().on(t.expiresAt)],
);
