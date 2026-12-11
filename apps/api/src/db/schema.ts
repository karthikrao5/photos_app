import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  point,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  halfvec,
  real,
  uuid,
  vector,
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
 * A library: the unit of ownership and isolation (ADR-0010). Every tenant table carries
 * `library_id`, and row-level security limits each connection to the library in its
 * `app.library_id` setting (src/db/scope.ts, migration rls).
 */
export const libraryStatus = pgEnum('library_status', ['pending', 'approved']);

export const libraries = pgTable('libraries', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  status: libraryStatus().notNull().default('pending'),
  /** Who asked for it; becomes its first admin when approved (ADR-0010, D10.3). */
  createdByAccountId: uuid().references((): AnyPgColumn => accounts.id, { onDelete: 'set null' }),
  /** Null means unlimited (ADR-0010, D10.4). */
  quotaBytes: bigint({ mode: 'number' }),
  usedBytes: bigint({ mode: 'number' }).notNull().default(0),
  /** Analyses per calendar month (ADR-0015, D15.5); null means unlimited. */
  analysisAllowance: integer(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  approvedAt: timestamp({ withTimezone: true }),
});

/**
 * The owning library of a tenant row. Defaults to the connection's `app.library_id`, so code
 * running in a library scope never has to pass it; with no scope set the insert fails.
 */
const libraryId = () =>
  uuid()
    .notNull()
    .default(sql`(current_setting('app.library_id'))::uuid`)
    .references((): AnyPgColumn => libraries.id, { onDelete: 'cascade' });

/**
 * The library of a row that belongs to a parent row in the same library. Its references are
 * composite (library_id, parent id) → parent (library_id, id): one check per reference, the
 * database refuses a row pointing into another library, and deleting the library reaches it
 * through the parent's cascade.
 */
const childLibraryId = () =>
  uuid()
    .notNull()
    .default(sql`(current_setting('app.library_id'))::uuid`);

/** `(library_id, id)` on a parent, the target of its children's composite references. */
const libraryKey = (table: string, t: { libraryId: AnyPgColumn; id: AnyPgColumn }) =>
  unique(`${table}_library_id_id_key`).on(t.libraryId, t.id);

/**
 * People (ADR-0010, D10.2). An account is created by its first sign-in through the identity
 * provider and is tied to that identity, never to its email (ADR-0011, D11.1). Row-level
 * security shows the connection's own account and the members of its current library.
 */
export const accounts = pgTable(
  'accounts',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The provider's verified email, refreshed at each sign-in. Not unique: identities are. */
    email: text().notNull(),
    name: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Set by the `accounts:disable` server command (D11.2): refused on the next request. */
    disabledAt: timestamp({ withTimezone: true }),
    /** Where `/` opens. */
    lastLibraryId: uuid().references((): AnyPgColumn => libraries.id, { onDelete: 'set null' }),
  },
  (t) => [index('accounts_email_lower_idx').on(sql`lower(${t.email})`)],
);

/** An identity at the provider: `(issuer, subject)` from the ID token (ADR-0011, D11.1). */
export const identities = pgTable(
  'identities',
  {
    issuer: text().notNull(),
    subject: text().notNull(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.issuer, t.subject] }), index().on(t.accountId)],
);

/** Roles in a library (ADR-0013, D13.1). */
export const memberRole = pgEnum('member_role', ['viewer', 'editor', 'admin']);

export const memberships = pgTable(
  'memberships',
  {
    libraryId: uuid()
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    role: memberRole().notNull(),
    joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.accountId] }), index().on(t.accountId)],
);

/**
 * Library invites (ADR-0013, D13.2): a code or link that makes whoever redeems it a member with
 * the invite's role. Only a hash of the code is stored. Revoking stops new joins; members who
 * already joined stay.
 */
export const libraryInvites = pgTable(
  'library_invites',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    role: memberRole().notNull(),
    codeHash: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** Null: unlimited. */
    maxUses: integer(),
    uses: integer().notNull().default(0),
    createdBy: uuid().references((): AnyPgColumn => accounts.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [libraryKey('library_invites', t)],
);

/** Who joined with which invite, for the invites list (D13.2). */
export const libraryInviteUses = pgTable(
  'library_invite_uses',
  {
    libraryId: childLibraryId(),
    inviteId: uuid().notNull(),
    accountId: uuid()
      .notNull()
      .references((): AnyPgColumn => accounts.id, { onDelete: 'cascade' }),
    joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.inviteId, t.accountId] }),
    foreignKey({
      name: 'library_invite_uses_invite_id_fk',
      columns: [t.libraryId, t.inviteId],
      foreignColumns: [libraryInvites.libraryId, libraryInvites.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Work waiting on whoever runs the server (ADR-0011, D11.2), listed and resolved by server
 * commands. The app role may only insert: it can raise actions, never read them.
 */
export const serverActionKind = pgEnum('server_action_kind', [
  'library_approval',
  'backup_problem',
]);
export const serverActionStatus = pgEnum('server_action_status', ['open', 'done', 'declined']);

export const serverActions = pgTable(
  'server_actions',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: serverActionKind().notNull(),
    libraryId: uuid().references((): AnyPgColumn => libraries.id, { onDelete: 'set null' }),
    summary: text().notNull(),
    status: serverActionStatus().notNull().default('open'),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp({ withTimezone: true }),
    /** The server command that resolved it. */
    resolvedBy: text(),
    /**
     * What a backup problem is about ('database', 'originals'): one open action per topic, so
     * a repeat doesn't raise another, and the next success resolves it (D12.7).
     */
    topic: text(),
  },
  (t) => [
    index().on(t.status, t.createdAt),
    index().on(t.libraryId),
    uniqueIndex('server_actions_open_topic_key')
      .on(t.topic)
      .where(sql`status = 'open' and topic is not null`),
  ],
);

/**
 * App sessions (ADR-0011, D11.3): an account signed in through the provider, or a share-code
 * viewer (D9.3–D9.5). The cookie holds a random token; only its SHA-256 is stored, so a
 * database leak doesn't hand out sessions.
 */
export const sessionKind = pgEnum('session_kind', ['account', 'viewer']);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    kind: sessionKind().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    userAgent: text(),
    /** Account sessions: whose. Disabling the account deletes them (D11.2). */
    accountId: uuid().references((): AnyPgColumn => accounts.id, { onDelete: 'cascade' }),
    /** Viewer sessions belong to an invite; deleting the invite ends them at once (D9.3). */
    inviteId: uuid().references((): AnyPgColumn => invites.id, { onDelete: 'cascade' }),
    /** The invite's library, so a viewer request can be scoped before the invite is read. */
    libraryId: uuid().references((): AnyPgColumn => libraries.id, { onDelete: 'cascade' }),
    /**
     * Account sessions: the provider's ID token from sign-in, sent back as `id_token_hint` on
     * sign-out so the provider ends its own session without asking.
     */
    idToken: text(),
  },
  (t) => [
    index().on(t.kind),
    index().on(t.expiresAt),
    index().on(t.inviteId),
    index().on(t.accountId),
    check(
      'sessions_kind_owner',
      sql`(${t.kind} = 'account' and ${t.accountId} is not null and ${t.inviteId} is null)
        or (${t.kind} = 'viewer' and ${t.inviteId} is not null and ${t.libraryId} is not null)`,
    ),
  ],
);

/**
 * Share invites (ADR-0009 D9.3–D9.5): one per person, granting one or more albums. Only a
 * SHA-256 of the normalized code is stored.
 */
export const invites = pgTable(
  'invites',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    label: text().notNull(),
    codeHash: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp({ withTimezone: true }),
  },
  (t) => [libraryKey('invites', t)],
);

export const inviteAlbums = pgTable(
  'invite_albums',
  {
    libraryId: childLibraryId(),
    inviteId: uuid().notNull(),
    albumId: uuid().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'invite_albums_invite_id_fk',
      columns: [t.libraryId, t.inviteId],
      foreignColumns: [invites.libraryId, invites.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'invite_albums_album_id_fk',
      columns: [t.libraryId, t.albumId],
      foreignColumns: [albums.libraryId, albums.id],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.inviteId, t.albumId] }),
    index().on(t.albumId),
  ],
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
    /**
     * How uploaded originals were protected after this backup (D12.7): verified (versioning
     * on), copied, external (left to the operator), or failed.
     */
    protectionStatus: text(),
    /** With ORIGINALS_PROTECTION=copy: originals copied by this run, and their bytes. */
    originalsCopied: integer(),
    originalsBytes: bigint({ mode: 'number' }),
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
    libraryId: libraryId(),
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
    /**
     * The named place nearest the effective location (ADR-0016, D16.3), from `places`:
     * city within 50 km; region and country within 200 km. Set by src/library/places.ts.
     */
    effCity: text(),
    effRegion: text(),
    effCountry: text(),
    /** Accent-folded, lower-cased place names for `place:`: curated place text and the above. */
    effPlaceKey: text().notNull().default(''),
    /** The primary file's camera, lower-cased make and model, for `camera:` searches. */
    effCamera: text(),

    // Curated metadata (ADR-0003, D3.2). Written only by the edit service (library/edits.ts).
    title: text(),
    caption: text(),
    favorite: boolean().notNull().default(false),
    rejected: boolean().notNull().default(false),
    /** Date override. Null precision = no override. Local (wall-clock) times, no time zone. */
    curDatePrecision: datePrecision(),
    curLocalTime: timestamp({ mode: 'string', precision: 3 }),
    curRangeEnd: timestamp({ mode: 'string', precision: 3 }),
    curDateLabel: text(),
    /** IANA zone name or fixed offset like "+05:30". */
    curTimeZone: text(),
    curLat: doublePrecision(),
    curLon: doublePrecision(),
    curPlace: text(),

    /**
     * Lower-cased words search matches against (D5.4): title, caption, place, tag and people
     * names, album titles, folder paths. Computed by the photos_search_texts() SQL function
     * (migration 0007); refreshed by the edit service, album changes and scans.
     */
    searchText: text().notNull().default(''),
    /**
     * What analysis says about the item's photo (ADR-0015, D15.3), lower-cased: description,
     * text in the image and suggested tags that aren't hidden. Kept apart from curated
     * search_text; maintained by src/library/analysis-text.ts.
     */
    analysisText: text().notNull().default(''),
    /** The photo's analysis categories, lower-cased, for `category:` (D16.4). */
    analysisCategories: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [
    // Timeline order (D5.3): by local capture day, then by moment within the day. Undated last.
    index('items_timeline_idx')
      .on(
        t.libraryId,
        t.effLocalDate.desc().nullsLast(),
        t.effSortAt.desc().nullsLast(),
        t.id.desc(),
      )
      .where(sql`${t.trashedAt} is null`),
    index('items_inbox_idx')
      .on(t.libraryId, t.id)
      .where(sql`${t.inbox} and ${t.trashedAt} is null`),
    index().on(t.libraryId, t.missing),
    // The navigation badges (D4.1, D4.5, D4.6) are counted on every page: one small partial
    // index per count, so none of them scans the whole library.
    index('items_inbox_count_idx')
      .on(t.libraryId)
      .where(sql`${t.inbox} and ${t.trashedAt} is null and not ${t.rejected}`),
    index('items_trash_count_idx')
      .on(t.libraryId, t.trashedAt)
      .where(sql`${t.trashedAt} is not null`),
    index('items_rejected_count_idx')
      .on(t.libraryId)
      .where(sql`${t.rejected} and ${t.trashedAt} is null`),
    libraryKey('items', t),
    index('items_search_trgm_idx').using('gin', t.libraryId, sql`${t.searchText} gin_trgm_ops`),
    // analysis_text, analysis_categories and eff_place_key have no indexes: at 100k photos per
    // library a scan answers their filters in under 100 ms, and every bulk edit would pay to
    // maintain them (decisions log, chunk 23).
  ],
);

/**
 * Where a library's files come from (ADR-0012, D12.1): its uploads, kept in object storage, and
 * at most one indexed folder on the server, read-only. A folder belongs to one library.
 */
export const sourceKind = pgEnum('source_kind', ['upload', 'folder']);
export const sources = pgTable(
  'sources',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    kind: sourceKind().notNull(),
    /** Shown as the source's top-level folder in the Folders view: "Uploads", or the folder's name. */
    name: text().notNull(),
    /** A folder source's path under the photos root, '/'-separated; null for uploads. */
    rootPath: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    libraryKey('sources', t),
    uniqueIndex('sources_one_kind_per_library').on(t.libraryId, t.kind),
    uniqueIndex('sources_root_path_key').on(t.rootPath),
    check('sources_root_path_check', sql`(${t.kind} = 'folder') = (${t.rootPath} is not null)`),
  ],
);

export const fileRole = pgEnum('file_role', ['primary', 'duplicate']);
export const imageFormat = pgEnum('image_format', ['jpeg', 'heic', 'png']);

/** The photos folder's directory tree as of the last scan (D5.2). Root is path ''. */
export const folders = pgTable(
  'folders',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: childLibraryId(),
    sourceId: uuid().notNull(),
    /** Relative to the source; '' is the source's own top-level folder. */
    path: text().notNull(),
    parentId: uuid().references((): AnyPgColumn => folders.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    depth: integer().notNull(),
    lastSeenScanId: uuid(),
  },
  (t) => [
    foreignKey({
      name: 'folders_source_id_fk',
      columns: [t.libraryId, t.sourceId],
      foreignColumns: [sources.libraryId, sources.id],
    }).onDelete('cascade'),
    uniqueIndex('folders_path_key').on(t.sourceId, t.path),
    index().on(t.libraryId, t.path),
  ],
);

/** One row per path under the photos folder (D2.4: identity is the path). */
export const files = pgTable(
  'files',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: childLibraryId(),
    itemId: uuid().notNull(),
    sourceId: uuid().notNull(),
    role: fileRole().notNull(),
    /** Relative to its source, '/'-separated. */
    path: text().notNull(),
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
  (t) => [
    libraryKey('files', t),
    foreignKey({
      name: 'files_item_id_fk',
      columns: [t.libraryId, t.itemId],
      foreignColumns: [items.libraryId, items.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'files_source_id_fk',
      columns: [t.libraryId, t.sourceId],
      foreignColumns: [sources.libraryId, sources.id],
    }).onDelete('cascade'),
    uniqueIndex('files_path_key').on(t.sourceId, t.path),
    index().on(t.libraryId, t.contentHash),
    index().on(t.itemId),
    index().on(t.folderId),
  ],
);

/** What the file says (D3.1). Refreshed when the file changes; never edited by the owner. */
export const extractedMetadata = pgTable(
  'extracted_metadata',
  {
    libraryId: childLibraryId(),
    fileId: uuid().primaryKey(),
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
  },
  (t) => [
    foreignKey({
      name: 'extracted_metadata_file_id_fk',
      columns: [t.libraryId, t.fileId],
      foreignColumns: [files.libraryId, files.id],
    }).onDelete('cascade'),
  ],
);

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
    libraryId: libraryId(),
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
  (t) => [libraryKey('scan_runs', t), index().on(t.libraryId, t.createdAt)],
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
    libraryId: childLibraryId(),
    runId: uuid().notNull(),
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
  (t) => [
    foreignKey({
      name: 'scan_entries_run_id_fk',
      columns: [t.libraryId, t.runId],
      foreignColumns: [scanRuns.libraryId, scanRuns.id],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.runId, t.path] }),
    index().on(t.runId, t.state),
  ],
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
    libraryId: childLibraryId(),
    itemId: uuid().notNull(),
    fileId: uuid().references(() => files.id, { onDelete: 'set null' }),
    kind: fileEventKind().notNull(),
    scanId: uuid(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    details: jsonb().notNull().default({}),
  },
  (t) => [
    foreignKey({
      name: 'file_events_item_id_fk',
      columns: [t.libraryId, t.itemId],
      foreignColumns: [items.libraryId, items.id],
    }).onDelete('cascade'),
    index().on(t.itemId, t.at),
  ],
);

export const derivativeKind = pgEnum('derivative_kind', ['thumb', 'preview', 'full']);
export const derivativeStatus = pgEnum('derivative_status', ['pending', 'ready', 'failed']);

/** Generated images, keyed by content hash so moves and duplicates share them (D2.1, D7.2). */
export const derivatives = pgTable(
  'derivatives',
  {
    libraryId: libraryId(),
    contentHash: text().notNull(),
    kind: derivativeKind().notNull(),
    status: derivativeStatus().notNull().default('pending'),
    width: integer(),
    height: integer(),
    bytes: integer(),
    error: text(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.contentHash, t.kind] }), index().on(t.status)],
);

/** Library settings (plan R3, R4): key/value, edited in Settings. */
export const settings = pgTable(
  'settings',
  {
    libraryId: libraryId(),
    key: text().notNull(),
    value: jsonb().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.key] })],
);

/** Flat tags (D3.2). Unique ignoring case; the first spelling entered is kept. */
export const tags = pgTable(
  'tags',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    name: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    libraryKey('tags', t),
    uniqueIndex('tags_name_key').on(t.libraryId, sql`lower(${t.name})`),
  ],
);

export const itemTags = pgTable(
  'item_tags',
  {
    libraryId: childLibraryId(),
    itemId: uuid().notNull(),
    tagId: uuid().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'item_tags_item_id_fk',
      columns: [t.libraryId, t.itemId],
      foreignColumns: [items.libraryId, items.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'item_tags_tag_id_fk',
      columns: [t.libraryId, t.tagId],
      foreignColumns: [tags.libraryId, tags.id],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.itemId, t.tagId] }),
    index().on(t.tagId),
  ],
);

/** People (D3.2): a separate field from tags, same rules. */
export const people = pgTable(
  'people',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    name: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    libraryKey('people', t),
    uniqueIndex('people_name_key').on(t.libraryId, sql`lower(${t.name})`),
  ],
);

export const itemPeople = pgTable(
  'item_people',
  {
    libraryId: childLibraryId(),
    itemId: uuid().notNull(),
    personId: uuid().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'item_people_item_id_fk',
      columns: [t.libraryId, t.itemId],
      foreignColumns: [items.libraryId, items.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'item_people_person_id_fk',
      columns: [t.libraryId, t.personId],
      foreignColumns: [people.libraryId, people.id],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.itemId, t.personId] }),
    index().on(t.personId),
  ],
);

/** One row per curated change, bulk or single (D3.4). */
export const editOperations = pgTable(
  'edit_operations',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    /** Strict order of operations, for undo conflict checks (timestamps can tie). */
    seq: bigint({ mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    kind: text().notNull(),
    summary: text().notNull(),
    itemCount: integer().notNull(),
    /** Who made the change (ADR-0013, D13.1): the scope's account, like `library_id`. */
    accountId: uuid()
      .notNull()
      .default(sql`(current_setting('app.account_id'))::uuid`)
      .references((): AnyPgColumn => accounts.id),
    undoOf: uuid().references((): AnyPgColumn => editOperations.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    libraryKey('edit_operations', t),
    uniqueIndex().on(t.seq),
    index().on(t.libraryId, t.createdAt),
    index().on(t.undoOf),
  ],
);

/** Old and new value per item and field. Deleted with the item when it's forgotten. */
export const editChanges = pgTable(
  'edit_changes',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    libraryId: childLibraryId(),
    operationId: uuid().notNull(),
    itemId: uuid().notNull(),
    field: text().notNull(),
    old: jsonb(),
    new: jsonb(),
  },
  (t) => [
    foreignKey({
      name: 'edit_changes_operation_id_fk',
      columns: [t.libraryId, t.operationId],
      foreignColumns: [editOperations.libraryId, editOperations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'edit_changes_item_id_fk',
      columns: [t.libraryId, t.itemId],
      foreignColumns: [items.libraryId, items.id],
    }).onDelete('cascade'),
    index().on(t.operationId),
    index().on(t.itemId, t.field),
  ],
);

/** Albums (D5.1): flat, made and ordered only by the owner. Scans never touch them. */
export const albums = pgTable(
  'albums',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: libraryId(),
    title: text().notNull(),
    description: text(),
    /** Owner-chosen cover; when unset (or not visible), the first member is used. */
    coverItemId: uuid().references(() => items.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [libraryKey('albums', t)],
);

/**
 * Album members. `position` is a fractional index (compare with collate "C"), so moving one
 * photo rewrites only its own row. Written only by the edit service.
 */
export const albumItems = pgTable(
  'album_items',
  {
    libraryId: childLibraryId(),
    albumId: uuid().notNull(),
    itemId: uuid().notNull(),
    position: text().notNull(),
    addedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'album_items_album_id_fk',
      columns: [t.libraryId, t.albumId],
      foreignColumns: [albums.libraryId, albums.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'album_items_item_id_fk',
      columns: [t.libraryId, t.itemId],
      foreignColumns: [items.libraryId, items.id],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.albumId, t.itemId] }),
    index('album_items_order_idx').on(t.albumId, sql`${t.position} collate "C"`),
    index().on(t.itemId),
  ],
);

/**
 * Every upload a library accepted (ADR-0012, D12.3–D12.6), by its path in the upload source.
 * The original is in object storage from the moment the row exists; processing it into an
 * item happens afterwards. Videos are kept and counted but not shown yet (D12.6).
 */
export const uploadKind = pgEnum('upload_kind', ['photo', 'video']);
export const uploadStatus = pgEnum('upload_status', ['pending', 'done', 'failed', 'kept']);
export const uploads = pgTable(
  'uploads',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: childLibraryId(),
    sourceId: uuid().notNull(),
    path: text().notNull(),
    contentHash: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    /** jpeg, heic or png for photos; the file extension for videos. */
    format: text().notNull(),
    kind: uploadKind().notNull(),
    status: uploadStatus().notNull().default('pending'),
    error: text(),
    attempts: integer().notNull().default(0),
    fileId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'uploads_source_id_fk',
      columns: [t.libraryId, t.sourceId],
      foreignColumns: [sources.libraryId, sources.id],
    }).onDelete('cascade'),
    uniqueIndex('uploads_path_key').on(t.sourceId, t.path),
    index().on(t.libraryId, t.contentHash),
    index().on(t.libraryId, t.status),
  ],
);

/**
 * Device passwords for phone backup (ADR-0011, D11.4): upload-only credentials for one library.
 * `id` is public (the WebDAV username, `dp_…`); only a SHA-256 of the secret is kept. Each
 * device uploads into its own folder of the library's uploads, `folder_name`.
 */
export const devicePasswords = pgTable(
  'device_passwords',
  {
    id: text().primaryKey(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    libraryId: uuid()
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    label: text().notNull(),
    folderName: text().notNull(),
    secretHash: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.accountId),
    uniqueIndex('device_passwords_active_folder_key')
      .on(t.libraryId, t.folderName)
      .where(sql`revoked_at is null`),
  ],
);

/** The fixed list of analysis categories (ADR-0015, D15.2). */
export const ANALYSIS_CATEGORIES = [
  'People',
  'Pets',
  'Food',
  'Nature',
  'City',
  'Travel',
  'Events',
  'Documents',
  'Screenshots',
  'Receipts',
  'Art',
  'Other',
] as const;
export const analysisCategory = pgEnum('analysis_category', ANALYSIS_CATEGORIES);
export const analysisStatus = pgEnum('analysis_status', ['done', 'failed']);
export const placeGuessKind = pgEnum('place_guess_kind', ['landmark', 'city', 'region', 'country']);

/**
 * What the analysis model produced for one photo content in a library (ADR-0015, D15.2):
 * suggestions, never curated metadata (D15.3). `stale` marks results an admin asked to
 * re-analyze (D15.7): they stay searchable until replaced.
 */
export const analysisResults = pgTable(
  'analysis_results',
  {
    libraryId: libraryId(),
    contentHash: text().notNull(),
    status: analysisStatus().notNull(),
    model: text().notNull(),
    analyzedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    error: text(),
    stale: boolean().notNull().default(false),
    description: text(),
    ocrText: text(),
    categories: analysisCategory()
      .array()
      .notNull()
      .default(sql`'{}'`),
    placeGuess: text(),
    placeGuessKind: placeGuessKind(),
    /** The place guess accent-folded and lower-cased, for `place:` (ADR-0016, D16.3). */
    placeGuessKey: text(),
  },
  (t) => [
    primaryKey({ columns: [t.libraryId, t.contentHash] }),
    index('analysis_results_stale_idx')
      .on(t.libraryId)
      .where(sql`stale`),
  ],
);

/** Suggested tags (D15.3), normalized to lower case. Hidden ones stay hidden after re-analysis. */
export const analysisTags = pgTable(
  'analysis_tags',
  {
    libraryId: libraryId(),
    contentHash: text().notNull(),
    tag: text().notNull(),
    hiddenAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.contentHash, t.tag] })],
);

/** Successful analyses per library per calendar month (UTC), against its allowance (D15.5). */
export const analysisUsage = pgTable(
  'analysis_usage',
  {
    libraryId: libraryId(),
    month: date({ mode: 'string' }).notNull(),
    count: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.month] })],
);

/**
 * Named places for photos' locations (ADR-0016, D16.3): GeoNames cities with 1,000+ people,
 * loaded by `places:load` from files baked into the API image. Shared by every library and
 * read-only for the app's role; no library data.
 */
export const places = pgTable(
  'places',
  {
    id: integer().primaryKey(),
    name: text().notNull(),
    region: text(),
    country: text(),
    countryCode: text().notNull(),
    lat: doublePrecision().notNull(),
    lon: doublePrecision().notNull(),
    /** (lon, lat), for nearest-neighbour search with the GiST index. */
    point: point({ mode: 'tuple' }).notNull(),
    population: integer().notNull().default(0),
    /** Accent-folded, lower-cased "name region country". */
    key: text().notNull(),
  },
  (t) => [index('places_point_idx').using('gist', t.point)],
);

/**
 * What each photo content looks like to CLIP (ADR-0016, D16.4, D16.5): a normalized image
 * embedding, computed on the server from the preview. Ranks description chips and More like
 * this. Every photo gets one, whether or not analysis is on.
 */
export const imageEmbeddings = pgTable(
  'image_embeddings',
  {
    libraryId: libraryId(),
    contentHash: text().notNull(),
    // Half precision: ranking 100k photos exactly is ~6x faster, with the same order.
    embedding: halfvec({ dimensions: 512 }).notNull(),
    model: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.libraryId, t.contentHash] }),
    index('image_embeddings_hnsw_idx').using('hnsw', t.embedding.op('halfvec_cosine_ops')),
  ],
);

/**
 * Interpretations of typed search sentences (ADR-0016, D16.4; plan A11), so repeating a
 * search costs nothing. The key covers the sentence, the model, the day and the library's
 * names offered to the model, so a new person or album makes a fresh interpretation.
 * Entries older than 30 days aren't used.
 */
export const queryInterpretations = pgTable(
  'query_interpretations',
  {
    libraryId: libraryId(),
    key: text().notNull(),
    model: text().notNull(),
    query: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.key] })],
);

/**
 * Face recognition (ADR-0016, D16.1, D16.2), on only when the library's admin switches it on.
 * Faces are found per photo content, on the server; similar faces form groups, and a named
 * group is linked to a person. Switching it off deletes all four tables' rows.
 */
export const faceScans = pgTable(
  'face_scans',
  {
    libraryId: libraryId(),
    contentHash: text().notNull(),
    model: text().notNull(),
    faces: smallint().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.contentHash] })],
);

export const faceGroups = pgTable(
  'face_groups',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: childLibraryId(),
    /** Set when an editor names the group: it stands for this person (D16.2). */
    personId: uuid(),
    /** Marked by an editor as not to be shown (strangers, posters). */
    hidden: boolean().notNull().default(false),
    /** The mean of its faces' embeddings; new faces join the nearest group (A13). */
    centroid: vector({ dimensions: 128 }).notNull(),
    faceCount: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    libraryKey('face_groups', t),
    foreignKey({
      name: 'face_groups_person_id_fk',
      columns: [t.libraryId, t.personId],
      foreignColumns: [people.libraryId, people.id],
    }).onDelete('set null (person_id)' as 'set null'),
    index().on(t.personId),
    index('face_groups_centroid_idx').using('hnsw', t.centroid.op('vector_cosine_ops')),
  ],
);

export const faces = pgTable(
  'faces',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryId: childLibraryId(),
    contentHash: text().notNull(),
    /** Fractions of the photo's width and height. */
    x: real().notNull(),
    y: real().notNull(),
    w: real().notNull(),
    h: real().notNull(),
    score: real().notNull(),
    embedding: vector({ dimensions: 128 }).notNull(),
    groupId: uuid(),
    /** Removed from its group by an editor: it stands for nobody and isn't regrouped. */
    removed: boolean().notNull().default(false),
    /** Put in its group by an editor (moved): kept there. */
    pinned: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    libraryKey('faces', t),
    foreignKey({
      name: 'faces_group_id_fk',
      columns: [t.libraryId, t.groupId],
      foreignColumns: [faceGroups.libraryId, faceGroups.id],
    }).onDelete('set null (group_id)' as 'set null'),
    index().on(t.contentHash),
    index().on(t.groupId),
  ],
);

/** "Same person?" proposals: two groups whose faces look alike (A13), until decided. */
export const faceMergeProposals = pgTable(
  'face_merge_proposals',
  {
    libraryId: childLibraryId(),
    groupA: uuid().notNull(),
    groupB: uuid().notNull(),
    distance: real().notNull(),
    dismissed: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.libraryId, t.groupA, t.groupB] }),
    foreignKey({
      name: 'face_merge_proposals_a_fk',
      columns: [t.libraryId, t.groupA],
      foreignColumns: [faceGroups.libraryId, faceGroups.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'face_merge_proposals_b_fk',
      columns: [t.libraryId, t.groupB],
      foreignColumns: [faceGroups.libraryId, faceGroups.id],
    }).onDelete('cascade'),
    check('face_merge_proposals_order', sql`${t.groupA} < ${t.groupB}`),
  ],
);
