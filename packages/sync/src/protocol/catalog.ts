import {
  FiniteNumber,
  MAX_SHORT_TEXT,
  NonEmptyShortText,
  NonNegativeInt,
  PathText,
  PositiveInt,
  RatingSchema,
} from '#protocol/primitives';
import {
  array,
  boolean,
  type InferOutput,
  literal,
  maxLength,
  maxValue,
  nullable,
  object,
  optional,
  picklist,
  pipe,
  string,
  variant,
} from 'valibot';

/** Maximum rows returned per catalog change page (matches the catalog's 4096-row batches). */
export const MAX_CATALOG_CHANGE_PAGE = 4096;

const MAX_EXIF_JSON_LENGTH = 65_536;
const MAX_ADJUSTMENTS_JSON_LENGTH = 262_144;
const MAX_TAGS_PER_ENTRY = 512;

const MigrationListSchema = pipe(array(NonEmptyShortText), maxLength(MAX_CATALOG_CHANGE_PAGE));
const PageLimitSchema = pipe(PositiveInt, maxValue(MAX_CATALOG_CHANGE_PAGE));
const CoversTextSchema = pipe(string(), maxLength(MAX_SHORT_TEXT));
const ExifJsonTextSchema = pipe(string(), maxLength(MAX_EXIF_JSON_LENGTH));
const AdjustmentsJsonTextSchema = pipe(string(), maxLength(MAX_ADJUSTMENTS_JSON_LENGTH));
const AdjustmentsSourceSchema = picklist(['sidecar', 'embedded', 'none']);
const ExifReadCodeSchema = pipe(NonNegativeInt, maxValue(2));
const EntryKindCodeSchema = pipe(NonNegativeInt, maxValue(3));
const TagListSchema = pipe(array(NonEmptyShortText), maxLength(MAX_TAGS_PER_ENTRY));

export const SnapshotMetadataSchema = object({
  catalogEpoch: NonEmptyShortText,
  changeNumber: NonNegativeInt,
  compressedBytes: NonNegativeInt,
  compression: literal('zstd'),
  createdMs: NonNegativeInt,
  formatVersion: PositiveInt,
  libraryId: NonEmptyShortText,
  migrations: MigrationListSchema,
  rawBytes: NonNegativeInt,
  sha256: NonEmptyShortText,
});
export type SnapshotMetadata = InferOutput<typeof SnapshotMetadataSchema>;

/** Keyset resume cursor across the ordered sections of a host catalog catch-up feed. */
export const CatalogCatchUpCursorSchema = variant('section', [
  object({
    changeNumber: NonNegativeInt,
    folder: PositiveInt,
    section: literal('folders'),
  }),
  object({
    changeNumber: NonNegativeInt,
    entry: PositiveInt,
    section: literal('entries'),
  }),
  object({
    changeNumber: NonNegativeInt,
    entry: PositiveInt,
    section: literal('entryTags'),
    tag: NonEmptyShortText,
  }),
  object({
    changeNumber: NonNegativeInt,
    entry: PositiveInt,
    section: literal('entryAdjustments'),
  }),
  object({
    changeNumber: NonNegativeInt,
    path: PathText,
    section: literal('folderRatings'),
  }),
  object({
    changeNumber: NonNegativeInt,
    directoryId: PathText,
    section: literal('indexedFolders'),
  }),
  object({
    changeNumber: NonNegativeInt,
    id: PositiveInt,
    section: literal('removedRows'),
  }),
]);
export type CatalogCatchUpCursor = InferOutput<typeof CatalogCatchUpCursorSchema>;

export const CatalogChangesRequestSchema = object({
  catalogEpoch: NonEmptyShortText,
  cursor: optional(CatalogCatchUpCursorSchema),
  limit: optional(PageLimitSchema),
  sinceChangeNumber: NonNegativeInt,
  upToChangeNumber: optional(NonNegativeInt),
});
export type CatalogChangesRequest = InferOutput<typeof CatalogChangesRequestSchema>;

/** An entry row in a catalog change page, carrying the host's entry and parent folder numbers. */
export const CatalogEntryChangeSchema = object({
  accessedMs: nullable(FiniteNumber),
  adjustmentsHash: optional(nullable(NonEmptyShortText)),
  approvalPercent: nullable(FiniteNumber),
  camera: nullable(NonEmptyShortText),
  changeNumber: PositiveInt,
  covers: nullable(CoversTextSchema),
  createdMs: nullable(FiniteNumber),
  /** True when only EXIF/details fields changed so views whose sort/filter ignores details only recount. */
  detailsOnly: boolean(),
  entry: PositiveInt,
  exif: nullable(ExifJsonTextSchema),
  exifRead: ExifReadCodeSchema,
  hasEntries: nullable(boolean()),
  hasSubfolders: nullable(boolean()),
  inode: optional(nullable(NonEmptyShortText)),
  /** 0 folder, 1 photo, 2 video, 3 other file. */
  kind: EntryKindCodeSchema,
  lens: nullable(NonEmptyShortText),
  likeCount: nullable(NonNegativeInt),
  modifiedMs: nullable(FiniteNumber),
  name: NonEmptyShortText,
  parent: PositiveInt,
  rating: RatingSchema,
  size: nullable(NonNegativeInt),
  tags: TagListSchema,
  takenMs: nullable(FiniteNumber),
  viewCount: nullable(NonNegativeInt),
});
export type CatalogEntryChange = InferOutput<typeof CatalogEntryChangeSchema>;

export const CatalogFolderChangeSchema = object({
  changeNumber: PositiveInt,
  entry: nullable(PositiveInt),
  folder: PositiveInt,
  path: PathText,
});
export type CatalogFolderChange = InferOutput<typeof CatalogFolderChangeSchema>;

export const CatalogEntryTagChangeSchema = object({
  changeNumber: PositiveInt,
  entry: PositiveInt,
  tag: NonEmptyShortText,
});

const CatalogEntryAdjustmentChangeSchema = object({
  adjustmentsHash: nullable(NonEmptyShortText),
  adjustmentsJson: nullable(AdjustmentsJsonTextSchema),
  changeNumber: PositiveInt,
  entry: PositiveInt,
  hasUnsupported: boolean(),
  readState: ExifReadCodeSchema,
  sidecarInode: nullable(NonEmptyShortText),
  sidecarModifiedMs: nullable(FiniteNumber),
  sidecarName: nullable(NonEmptyShortText),
  sidecarSize: nullable(NonNegativeInt),
  source: AdjustmentsSourceSchema,
});

export const CatalogIndexedFolderChangeSchema = object({
  changeNumber: PositiveInt,
  directoryId: PathText,
});

export const CatalogLibrarySummarySchema = object({
  changeNumber: PositiveInt,
  covers: nullable(CoversTextSchema),
  hasEntries: nullable(boolean()),
  hasSubfolders: nullable(boolean()),
});

export const CatalogRemovedRowSchema = object({
  changeNumber: PositiveInt,
  removedMs: NonNegativeInt,
  rowId: NonEmptyShortText,
  table: picklist([
    'entries',
    'folders',
    'folder_ratings',
    'entry_tags',
    'entry_adjustments',
    'indexed_folders',
  ]),
});
export type CatalogRemovedRow = InferOutput<typeof CatalogRemovedRowSchema>;

export const CatalogFolderRatingChangeSchema = object({
  changeNumber: PositiveInt,
  path: PathText,
  ratedMs: optional(NonNegativeInt),
  rating: RatingSchema,
});
export type CatalogFolderRatingChange = InferOutput<typeof CatalogFolderRatingChangeSchema>;

const EntryChangeListSchema = pipe(
  array(CatalogEntryChangeSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);
const EntryTagChangeListSchema = pipe(
  array(CatalogEntryTagChangeSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);
const EntryAdjustmentChangeListSchema = pipe(
  array(CatalogEntryAdjustmentChangeSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);
const FolderChangeListSchema = pipe(
  array(CatalogFolderChangeSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);
const FolderRatingChangeListSchema = pipe(
  array(CatalogFolderRatingChangeSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);
const IndexedFolderChangeListSchema = pipe(
  array(CatalogIndexedFolderChangeSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);
const RemovedRowListSchema = pipe(
  array(CatalogRemovedRowSchema),
  maxLength(MAX_CATALOG_CHANGE_PAGE),
);

export const CatalogChangesResponseSchema = object({
  catalogEpoch: NonEmptyShortText,
  entries: EntryChangeListSchema,
  entryAdjustments: optional(EntryAdjustmentChangeListSchema),
  entryTags: optional(EntryTagChangeListSchema),
  folderRatings: FolderRatingChangeListSchema,
  folders: FolderChangeListSchema,
  formatVersion: PositiveInt,
  fromChangeNumber: NonNegativeInt,
  hasMore: boolean(),
  indexedFolders: optional(IndexedFolderChangeListSchema),
  latestChangeNumber: NonNegativeInt,
  librarySummary: optional(nullable(CatalogLibrarySummarySchema)),
  minRetainedChangeNumber: optional(NonNegativeInt),
  nextCursor: optional(nullable(CatalogCatchUpCursorSchema)),
  removed: RemovedRowListSchema,
  /** True when the client is behind the 90-day removed-row retention window or the epoch changed. */
  requiresSnapshot: boolean(),
  requiresSnapshotReason: optional(picklist(['epochChanged', 'tombstonesPruned'])),
  toChangeNumber: NonNegativeInt,
  totalEntries: optional(NonNegativeInt),
});
export type CatalogChangesResponse = InferOutput<typeof CatalogChangesResponseSchema>;

/** The most files a client may ask the numbers of at once: as many as one screen's thumbnails. */
export const MAX_ENTRY_NUMBERS = 2048;

/**
 * Asks which numbers a host knows these files by. Each host numbers its own catalog, so a client
 * showing the library as another host lists it has to ask before reading a file from this one.
 */
export const EntryNumbersRequestSchema = object({
  paths: pipe(array(PathText), maxLength(MAX_ENTRY_NUMBERS)),
});

const NumberedFileSchema = object({
  /** Names the photo's edits as this host has them; `null`, or left out by older hosts, without. */
  adjustmentsHash: optional(nullable(NonEmptyShortText)),
  entry: PositiveInt,
  modifiedMs: FiniteNumber,
  path: PathText,
  size: NonNegativeInt,
});

export const EntryNumbersResponseSchema = object({
  /**
   * The files the host has, with the size, modified time and edits that say which version of each
   * it has.
   */
  files: pipe(array(NumberedFileSchema), maxLength(MAX_ENTRY_NUMBERS)),
});
export type EntryNumbersResponse = InferOutput<typeof EntryNumbersResponseSchema>;
