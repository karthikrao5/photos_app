import { z } from 'zod';
import { CuratedValues, DatePrecision, ListQuery } from './edits.ts';

export { DatePrecision, ListQuery };

export const ScanStatus = z.enum([
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);
export const ScanPhase = z.enum(['check', 'discover', 'hash', 'reconcile', 'done']);

/** A scan of the photos folder (ADR-0002, D2.3) with live progress. */
export const ScanRun = z.object({
  id: z.string(),
  status: ScanStatus,
  phase: ScanPhase,
  pauseRequested: z.boolean(),
  cancelRequested: z.boolean(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
  progress: z.object({
    discovered: z.number(),
    pending: z.number(),
    hashed: z.number(),
    unchanged: z.number(),
    errors: z.number(),
  }),
  /** What the scan changed (D2.4). */
  result: z.object({
    new: z.number(),
    changed: z.number(),
    moved: z.number(),
    reappeared: z.number(),
    duplicate: z.number(),
    missing: z.number(),
  }),
  /** Files that aren't supported still images, counted (D2.6). */
  ignored: z.object({ video: z.number(), raw: z.number(), other: z.number() }),
});
export type ScanRun = z.infer<typeof ScanRun>;

export const CurrentScanResponse = z.object({ scan: ScanRun.nullable() });
export type CurrentScanResponse = z.infer<typeof CurrentScanResponse>;

export const LibraryStats = z.object({
  items: z.number(),
  inbox: z.number(),
  missing: z.number(),
  duplicateFiles: z.number(),
  thumbnails: z.object({ pending: z.number(), ready: z.number(), failed: z.number() }),
});
export type LibraryStats = z.infer<typeof LibraryStats>;

/** One cell in any grid (timeline, inbox, album, folder, search). */
export const GridItem = z.object({
  id: z.string(),
  /** Content hash of the primary file: thumbnails are served by hash (immutable). */
  hash: z.string().nullable(),
  thumbReady: z.boolean(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  localDate: z.string().nullable(),
  sortAt: z.iso.datetime().nullable(),
  precision: DatePrecision.nullable(),
  /** Approximate dates are displayed as entered, e.g. "Summer 1985" (D3.3). */
  label: z.string().nullable(),
  missing: z.boolean(),
  inbox: z.boolean(),
  favorite: z.boolean(),
  rejected: z.boolean(),
  /** In the Trash and on the exported deletion list, waiting to be deleted from the drive. */
  trashEmptied: z.boolean(),
  /** Only albums show trashed members (flagged, D5.1). */
  trashed: z.boolean(),
});
export type GridItem = z.infer<typeof GridItem>;

/** Per-day counts for the whole timeline, so the client can lay it out before loading items. */
export const TimelineIndex = z.object({
  days: z.array(z.object({ day: z.string(), count: z.number() })),
  undated: z.number(),
  total: z.number(),
});
export type TimelineIndex = z.infer<typeof TimelineIndex>;

export const ItemsResponse = z.object({ items: z.array(GridItem) });
export type ItemsResponse = z.infer<typeof ItemsResponse>;

export const ItemFile = z.object({
  id: z.string(),
  path: z.string(),
  role: z.enum(['primary', 'duplicate']),
  format: z.enum(['jpeg', 'heic', 'png']),
  size: z.number(),
  missingSince: z.iso.datetime().nullable(),
});

export const ExtractedMetadata = z.object({
  takenLocal: z.string().nullable(),
  takenOffsetMinutes: z.number().nullable(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  lens: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  orientation: z.number().nullable(),
  raw: z.record(z.string(), z.unknown()),
});

export const ItemEvent = z.object({
  kind: z.enum(['added', 'changed', 'moved', 'missing', 'reappeared', 'duplicate']),
  at: z.iso.datetime(),
  details: z.record(z.string(), z.unknown()),
});

/** The analysis categories (ADR-0015, D15.2); the API's enum has the same values. */
export const AnalysisCategory = z.enum([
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
]);

/** What photo analysis says about an item's photo: suggestions, never curated (D15.3). */
export const ItemSuggestions = z.object({
  status: z.enum(['done', 'failed']),
  model: z.string(),
  analyzedAt: z.iso.datetime(),
  tags: z.array(z.object({ tag: z.string(), hidden: z.boolean() })),
  categories: z.array(AnalysisCategory),
  description: z.string().nullable(),
  ocrText: z.string().nullable(),
  /** Where the model thinks the photo was taken; never the photo's location. */
  placeGuess: z
    .object({ name: z.string(), kind: z.enum(['landmark', 'city', 'region', 'country']) })
    .nullable(),
});
export type ItemSuggestions = z.infer<typeof ItemSuggestions>;

/** Everything the viewer's info panel and the detail panel show (D4.4). */
export const ItemDetail = z.object({
  id: z.string(),
  hash: z.string().nullable(),
  previewReady: z.boolean(),
  inbox: z.boolean(),
  missing: z.boolean(),
  reviewedAt: z.iso.datetime().nullable(),
  trashedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** Curated values (D3.2); `effective` merges them with `extracted` (D3.1). */
  curated: CuratedValues,
  effective: z.object({
    /** The zone the local time is in: curated, else camera offset, else the library default. */
    timeZone: z.string(),
    sortAt: z.iso.datetime().nullable(),
    localDate: z.string().nullable(),
    precision: DatePrecision.nullable(),
    label: z.string().nullable(),
    lat: z.number().nullable(),
    lon: z.number().nullable(),
    place: z.string().nullable(),
    /** The named place nearest the location (ADR-0016, D16.3). */
    city: z.string().nullable(),
    region: z.string().nullable(),
    country: z.string().nullable(),
  }),
  extracted: ExtractedMetadata.nullable(),
  files: z.array(ItemFile),
  events: z.array(ItemEvent),
  /** Null until the photo is analyzed, or without analysis (ADR-0015). */
  suggestions: ItemSuggestions.nullable(),
  /**
   * Faces found in the photo (ADR-0016, D16.2): `person` set when the face's group is named.
   * Recognized people are those not already in the curated People. Empty with face
   * recognition off.
   */
  faces: z.array(
    z.object({
      id: z.string(),
      box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
      groupId: z.string().nullable(),
      person: z.object({ id: z.string(), name: z.string() }).nullable(),
    }),
  ),
});
export type ItemDetail = z.infer<typeof ItemDetail>;

export const ListView = z.enum(['timeline', 'inbox', 'trash', 'album', 'folder', 'search']);

export const ListResponse = z.object({ items: z.array(GridItem), total: z.number() });
export type ListResponse = z.infer<typeof ListResponse>;

export const CountsResponse = z.object({
  inbox: z.number(),
  trash: z.number(),
  rejected: z.number(),
  missing: z.number(),
});
export type CountsResponse = z.infer<typeof CountsResponse>;

export const AlbumSummary = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  /** Visible members (not trashed or rejected). */
  count: z.number(),
  coverItemId: z.string().nullable(),
  coverHash: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type AlbumSummary = z.infer<typeof AlbumSummary>;
export const AlbumsResponse = z.object({ albums: z.array(AlbumSummary) });
export const AlbumCreate = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(5000).nullable().optional(),
});
export const AlbumPatch = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(5000).nullable().optional(),
  coverItemId: z.uuid().nullable().optional(),
});

export const FolderSummary = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  itemCount: z.number(),
  folderCount: z.number(),
});
export const FolderResponse = z.object({
  folder: FolderSummary,
  ancestors: z.array(z.object({ id: z.string(), name: z.string(), path: z.string() })),
  children: z.array(FolderSummary),
});
export type FolderResponse = z.infer<typeof FolderResponse>;

export const MissingItem = z.object({
  id: z.string(),
  hash: z.string().nullable(),
  missingSince: z.iso.datetime().nullable(),
  paths: z.array(z.object({ path: z.string(), missingSince: z.iso.datetime().nullable() })),
  curated: z.object({
    any: z.boolean(),
    title: z.string().nullable(),
    caption: z.string().nullable(),
    favorite: z.boolean(),
    rejected: z.boolean(),
    trashed: z.boolean(),
    dateEdited: z.boolean(),
    locationEdited: z.boolean(),
    tags: z.array(z.string()),
    people: z.array(z.string()),
    albums: z.array(z.string()),
  }),
});
export type MissingItem = z.infer<typeof MissingItem>;
export const MissingResponse = z.object({
  total: z.number(),
  /** How many of all missing items carry curated data. */
  curatedTotal: z.number(),
  lastBackupAt: z.iso.datetime().nullable(),
  /** No successful backup in the last 26 hours: warn before forgetting. */
  backupWarning: z.boolean(),
  items: z.array(MissingItem),
});
export type MissingResponse = z.infer<typeof MissingResponse>;
export const ForgetRequest = z.object({
  selection: z.union([
    z.object({ ids: z.array(z.uuid()).min(1).max(100_000) }),
    z.object({ all: z.literal(true) }),
  ]),
  /** The number of items the owner confirmed; must match what would be forgotten. */
  expectedCount: z.number().int().min(1),
});
export const ForgetResult = z.object({
  forgotten: z.number(),
  curated: z.number(),
  operationId: z.string(),
});

export const DuplicateSort = z.enum(['wasted', 'count', 'path']);
export const DuplicateGroup = z.object({
  hash: z.string(),
  size: z.number(),
  count: z.number(),
  wasted: z.number(),
  files: z.array(
    z.object({
      path: z.string(),
      folder: z.string(),
      itemId: z.string(),
      role: z.enum(['primary', 'duplicate']),
    }),
  ),
});
export type DuplicateGroup = z.infer<typeof DuplicateGroup>;
export const DuplicatesResponse = z.object({
  groups: z.number(),
  files: z.number(),
  /** Bytes that extra copies take up. */
  wasted: z.number(),
  items: z.array(DuplicateGroup),
});
export type DuplicatesResponse = z.infer<typeof DuplicatesResponse>;

// ---- Sharing (ADR-0009 D9.3–D9.5, ADR-0006 D6.4) ----

export const InviteSummary = z.object({
  id: z.string(),
  label: z.string(),
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  expired: z.boolean(),
  albums: z.array(z.object({ id: z.string(), title: z.string() })),
});
export type InviteSummary = z.infer<typeof InviteSummary>;
export const InvitesResponse = z.object({
  /** SHARING_ENABLED: while false, share pages and /api/public return 404. */
  enabled: z.boolean(),
  invites: z.array(InviteSummary),
});
export const InviteCreate = z.object({
  label: z.string().min(1).max(100),
  albumIds: z.array(z.uuid()).min(1).max(500),
  expiresAt: z.iso.datetime().nullable().optional(),
});
export const InvitePatch = z.object({
  label: z.string().min(1).max(100).optional(),
  albumIds: z.array(z.uuid()).min(1).max(500).optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
});
/** The code is shown once, at creation; only its hash is kept. */
export const InviteCreated = z.object({
  invite: InviteSummary,
  code: z.string(),
  link: z.string(),
});

export const RedeemRequest = z.object({ code: z.string().min(1).max(64) });
/**
 * What a viewer may see (D6.4). These schemas are the allow-list: response serialization drops
 * anything not listed. Never: tags, location, paths, camera details, originals.
 */
export const ViewerAlbum = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  count: z.number(),
  coverHash: z.string().nullable(),
});
export const ViewerAlbumsResponse = z.object({ albums: z.array(ViewerAlbum) });
export const ViewerPhoto = z.object({
  id: z.string(),
  hash: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  localDate: z.string().nullable(),
  precision: z.string().nullable(),
  /** Approximate dates as entered ("Summer 2024"). */
  dateLabel: z.string().nullable(),
  people: z.array(z.string()),
});
export type ViewerPhoto = z.infer<typeof ViewerPhoto>;
export const ViewerAlbumResponse = z.object({ album: ViewerAlbum, photos: z.array(ViewerPhoto) });
export type ViewerAlbumResponse = z.infer<typeof ViewerAlbumResponse>;
