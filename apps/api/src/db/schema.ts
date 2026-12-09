import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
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

/** One row per backup attempt (ADR-0007, D7.1). */
export const backupStatus = pgEnum('backup_status', ['running', 'succeeded', 'failed']);
export const backupTrigger = pgEnum('backup_trigger', ['scheduled', 'manual', 'initial']);

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    status: backupStatus().notNull().default('running'),
    trigger: backupTrigger().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    fileName: text(),
    sizeBytes: bigint({ mode: 'number' }),
    sha256: text(),
    error: text(),
    /** Set when retention deleted the file. */
    prunedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.startedAt)],
);

// ---------------------------------------------------------------------------------------------
// Library (ADR-0002, ADR-0003 extracted layer, ADR-0008 D8.1)
// ---------------------------------------------------------------------------------------------

export const datePrecision = pgEnum('date_precision', [
  'exact',
  'day',
  'month',
  'season',
  'year',
  'decade',
]);

/**
 * The unit of curation (D8.1). May be backed by several files. The eff_* columns are the
 * effective values (curated over extracted, D3.1), stored so browsing stays fast at 100k items;
 * they are recomputed whenever their inputs change.
 */
export const items = pgTable(
  'items',
  {
    id: uuid().primaryKey().defaultRandom(),
    primaryFileId: uuid(),
    inbox: boolean().notNull().default(true),
    reviewedAt: timestamp({ withTimezone: true }),
    trashedAt: timestamp({ withTimezone: true }),
    trashEmptiedAt: timestamp({ withTimezone: true }),
    /** True when every file of the item is missing (D2.4). */
    missing: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),

    effSortAt: timestamp({ withTimezone: true }),
    effLocalDate: date({ mode: 'string' }),
    effDatePrecision: datePrecision(),
    effDateLabel: text(),
    effRangeStart: timestamp({ withTimezone: true }),
    effRangeEnd: timestamp({ withTimezone: true }),
    effLat: doublePrecision(),
    effLon: doublePrecision(),
    effPlace: text(),
  },
  (t) => [
    // Timeline order (D5.3): by local capture day, then by moment within the day. Undated last.
    index('items_timeline_idx')
      .on(t.effLocalDate.desc().nullsLast(), t.effSortAt.desc().nullsLast(), t.id.desc())
      .where(sql`${t.trashedAt} is null`),
    index('items_inbox_idx')
      .on(t.id)
      .where(sql`${t.inbox} and ${t.trashedAt} is null`),
    index().on(t.missing),
  ],
);

export const fileRole = pgEnum('file_role', ['primary', 'duplicate']);
export const imageFormat = pgEnum('image_format', ['jpeg', 'heic', 'png']);

/** The photos folder's directory tree as of the last scan (D5.2). Root is path ''. */
export const folders = pgTable('folders', {
  id: uuid().primaryKey().defaultRandom(),
  path: text().notNull().unique(),
  parentId: uuid().references((): AnyPgColumn => folders.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  depth: integer().notNull(),
  lastSeenScanId: uuid(),
});

/** One row per path under the photos folder (D2.4: identity is the path). */
export const files = pgTable(
  'files',
  {
    id: uuid().primaryKey().defaultRandom(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    role: fileRole().notNull(),
    /** Relative to the photos folder, '/'-separated. */
    path: text().notNull().unique(),
    folderId: uuid().references(() => folders.id, { onDelete: 'set null' }),
    size: bigint({ mode: 'number' }).notNull(),
    mtimeMs: bigint({ mode: 'number' }).notNull(),
    contentHash: text().notNull(),
    format: imageFormat().notNull(),
    missingSince: timestamp({ withTimezone: true }),
    lastSeenScanId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.contentHash), index().on(t.itemId), index().on(t.folderId)],
);

/** What the file says (D3.1). Refreshed when the file changes; never edited by the owner. */
export const extractedMetadata = pgTable('extracted_metadata', {
  fileId: uuid()
    .primaryKey()
    .references(() => files.id, { onDelete: 'cascade' }),
  /** Camera-local capture time, no zone: 'YYYY-MM-DD HH:MM:SS.sss'. */
  takenLocal: timestamp({ mode: 'string', precision: 3 }),
  /** UTC offset recorded by the camera (OffsetTimeOriginal), if any. */
  takenOffsetMinutes: integer(),
  lat: doublePrecision(),
  lon: doublePrecision(),
  make: text(),
  model: text(),
  lens: text(),
  width: integer(),
  height: integer(),
  orientation: integer(),
  raw: jsonb(),
  extractedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const scanStatus = pgEnum('scan_status', [
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);
export const scanPhase = pgEnum('scan_phase', ['check', 'discover', 'hash', 'reconcile', 'done']);

/** Scan state is all in the database, so a scan can be paused and resumed (D2.3). */
export const scanRuns = pgTable(
  'scan_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    status: scanStatus().notNull().default('queued'),
    phase: scanPhase().notNull().default('check'),
    pauseRequested: boolean().notNull().default(false),
    cancelRequested: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    /** Counts found while discovering (ignored files by category) and reconciling. */
    counters: jsonb().notNull().default({}),
    error: text(),
  },
  (t) => [index().on(t.createdAt)],
);

export const scanEntryState = pgEnum('scan_entry_state', [
  'pending',
  'hashed',
  'unchanged',
  'error',
]);

export const scanEntries = pgTable(
  'scan_entries',
  {
    runId: uuid()
      .notNull()
      .references(() => scanRuns.id, { onDelete: 'cascade' }),
    path: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    mtimeMs: bigint({ mode: 'number' }).notNull(),
    state: scanEntryState().notNull().default('pending'),
    contentHash: text(),
    format: imageFormat(),
    extracted: jsonb(),
    error: text(),
    reconciled: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.runId, t.path] }), index().on(t.runId, t.state)],
);

export const fileEventKind = pgEnum('file_event_kind', [
  'added',
  'changed',
  'moved',
  'missing',
  'reappeared',
  'duplicate',
]);

/** What happened to a file on the drive (D2.4: changes are logged). */
export const fileEvents = pgTable(
  'file_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    fileId: uuid().references(() => files.id, { onDelete: 'set null' }),
    kind: fileEventKind().notNull(),
    scanId: uuid(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    details: jsonb().notNull().default({}),
  },
  (t) => [index().on(t.itemId, t.at)],
);

export const derivativeKind = pgEnum('derivative_kind', ['thumb', 'preview', 'full']);
export const derivativeStatus = pgEnum('derivative_status', ['pending', 'ready', 'failed']);

/** Generated images, keyed by content hash so moves and duplicates share them (D2.1, D7.2). */
export const derivatives = pgTable(
  'derivatives',
  {
    contentHash: text().notNull(),
    kind: derivativeKind().notNull(),
    status: derivativeStatus().notNull().default('pending'),
    width: integer(),
    height: integer(),
    bytes: integer(),
    error: text(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.contentHash, t.kind] }), index().on(t.status)],
);
