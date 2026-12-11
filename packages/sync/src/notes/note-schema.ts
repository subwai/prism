import { hashTrashPlan } from '#notes/trash-plan-hash';
import { normalizeLibraryPath } from '#paths/normalize';
import {
  NonEmptyShortText,
  NonNegativeInt,
  PathText,
  PositiveInt,
  RatingSchema,
} from '#protocol/primitives';
import { FILTER_FIELDS, VIEW_DEPTHS } from '@prism/shared';
import {
  array,
  check,
  finite,
  type InferOutput,
  literal,
  maxLength,
  nullable,
  number,
  picklist,
  pipe,
  record,
  regex,
  strictObject,
  string,
  variant,
} from 'valibot';

/**
 * The note format this build writes. A version covers both the fields below and the merge rules
 * in `merge/`, so two builds that read the same version always merge notes the same way.
 * Changing either one means a new version.
 */
export const NOTE_FORMAT_VERSION = 1;

/** Every note format this build can read. A reader stops at any other version. */
export const READABLE_NOTE_FORMATS: readonly number[] = [NOTE_FORMAT_VERSION];

/**
 * The most entries one Trash note may plan. A run that size is already far past the ~500 items
 * that need an owner's confirmation; the cap keeps one note's size bounded (about 40 MB of JSON).
 */
export const MAX_TRASH_PLAN_ENTRIES = 200_000;

const MAX_KEYWORD_LENGTH = 256;
const MAX_SEARCH_TEXT = 1024;
const MAX_FILTER_VALUES = 256;
const MAX_TRASH_DECISIONS = 10_000;

/** A note's ID: 128 random bits as 32 lowercase hex characters. */
export const OpIdSchema = pipe(string(), regex(/^[0-9a-f]{32}$/u, 'Op ID must be 32 hex digits.'));

/**
 * A hash that names its algorithm, such as `sha256:<hex>`, so a later build can change the
 * algorithm without misreading older notes.
 */
export const NamedHashSchema = pipe(
  string(),
  regex(/^[a-z0-9-]{1,32}:[0-9a-f]{16,128}$/u, 'Hash must look like "<algorithm>:<hex>".'),
);

/** A file ID as a decimal string, since 64-bit and ReFS 128-bit IDs don't fit a JS number. */
const FileIdTextSchema = pipe(string(), regex(/^\d{1,40}$/u, 'File ID must be decimal digits.'));

/** A library-relative path to a file or folder, kept with its exact characters. */
const LibraryPathSchema = pipe(
  PathText,
  check(
    (path) => normalizeLibraryPath(path).kind === 'valid',
    'Path must be a valid library-relative path.',
  ),
);

/** Like `LibraryPathSchema`, but `.` for the library's own root folder is allowed too. */
const FolderPathSchema = pipe(
  PathText,
  check(
    (path) => normalizeLibraryPath(path, { allowRoot: true }).kind === 'valid',
    'Folder must be a valid library-relative path or ".".',
  ),
);

/** A single file or folder name, with no separators. */
const NameSchema = pipe(
  NonEmptyShortText,
  check((name) => {
    const parsed = normalizeLibraryPath(name);
    return parsed.kind === 'valid' && parsed.value.segments.length === 1;
  }, 'Name must be one path segment.'),
);

/** Wall-clock milliseconds as a file system reports them; fractions and dates before 1970 occur. */
const TimeMsSchema = pipe(number(), finite());

/**
 * The file as the device saw it when it made the note. The primary applies the note only to a
 * file that still matches, and never to a different file.
 */
export const FileIdentitySchema = strictObject({
  /**
   * Op ID of this device's previous note on the same file, when that note was not yet applied
   * as this one was made. The file is then expected as that note left it, not as seen here.
   */
  afterOwnNote: nullable(OpIdSchema),
  /** A fingerprint of the file's content, or `null` if the device has none for it. */
  contentFingerprint: nullable(NamedHashSchema),
  /** The file's ID on the disk it was seen on. Only a hint: a rebuilt host numbers files anew. */
  fileIdHint: nullable(FileIdTextSchema),
  /** Milliseconds since 1970. Matched with a tolerance, since systems keep times differently. */
  modifiedTimeMs: TimeMsSchema,
  /** The exact library-relative path, character for character. Notes are applied by it. */
  path: LibraryPathSchema,
  sizeBytes: NonNegativeInt,
});
export type FileIdentity = InferOutput<typeof FileIdentitySchema>;

/** A folder as the device saw it. Folders have no size, and their times move with their contents. */
export const FolderIdentitySchema = strictObject({
  /** The folder's ID on the disk it was seen on. Only a hint, as for files. */
  fileIdHint: nullable(FileIdTextSchema),
  /** The exact library-relative path, character for character. */
  path: LibraryPathSchema,
});
export type FolderIdentity = InferOutput<typeof FolderIdentitySchema>;

const RateFileSchema = strictObject({
  file: FileIdentitySchema,
  kind: literal('rate-file'),
  /** The new rating, or `null` to clear it. */
  rating: RatingSchema,
});

/** Adds or removes one keyword. Each keyword merges on its own, so others are left untouched. */
const ChangeKeywordSchema = strictObject({
  action: picklist(['add', 'remove']),
  file: FileIdentitySchema,
  keyword: pipe(NonEmptyShortText, maxLength(MAX_KEYWORD_LENGTH)),
  kind: literal('change-keyword'),
});

const RenameFileSchema = strictObject({
  file: FileIdentitySchema,
  kind: literal('rename-file'),
  /** The new name in the same folder. */
  newName: NameSchema,
});

const RenameFolderSchema = strictObject({
  folder: FolderIdentitySchema,
  kind: literal('rename-folder'),
  /** The new name in the same parent folder. */
  newName: NameSchema,
});

const RateFolderSchema = strictObject({
  folder: FolderIdentitySchema,
  kind: literal('rate-folder'),
  /** The new rating, or `null` to clear it. */
  rating: RatingSchema,
});

const TrashDecisionSchema = picklist(['keep', 'only', 'rescue', 'trash']);
const FilterValuesSchema = pipe(array(NonEmptyShortText), maxLength(MAX_FILTER_VALUES));

/** Decisions the user made about single rows in the Trash dialog, by the row's exact path. */
const TrashDecisionsSchema = pipe(
  record(LibraryPathSchema, TrashDecisionSchema),
  check(
    (decisions) => Object.keys(decisions).length <= MAX_TRASH_DECISIONS,
    'Too many single-row Trash decisions.',
  ),
);

/**
 * What a Trash run covered, as the user chose it: the folder, how deep, the search and filters,
 * and the Trash dialog's choices. The primary expands it again and compares the result with the
 * planned entries.
 */
const TrashScopeSchema = strictObject({
  decisions: TrashDecisionsSchema,
  /** The Trash dialog's default decision for each reason a row can have. */
  defaults: strictObject({
    conflict: picklist(['keep', 'rescue', 'trash']),
    empty: picklist(['keep', 'trash']),
    inside: picklist(['keep', 'trash']),
    leftover: picklist(['keep', 'trash']),
  }),
  depth: picklist(VIEW_DEPTHS),
  filter: record(picklist(FILTER_FIELDS), FilterValuesSchema),
  folderPath: FolderPathSchema,
  search: pipe(string(), maxLength(MAX_SEARCH_TEXT)),
});
export type TrashScope = InferOutput<typeof TrashScopeSchema>;

function listsEachPathOnce(entries: FileIdentity[]): boolean {
  const paths = new Set(entries.map((entry) => entry.path));
  return paths.size === entries.length;
}

/** The entries a Trash run planned to move, each path once. */
const PlannedEntriesSchema = pipe(
  array(FileIdentitySchema),
  maxLength(MAX_TRASH_PLAN_ENTRIES),
  check(listsEachPathOnce, 'A Trash plan must not list one path twice.'),
);

/**
 * Moves what a scope covers into Prism's Trash. It carries the exact entries it planned and a
 * hash of their paths; if expanding the scope later gives a different list, the note is set
 * aside. There is no note for deleting for good or emptying the Trash.
 */
const TrashSchema = strictObject({
  kind: literal('trash'),
  /** `hashTrashPlan` of the planned entries' paths. */
  planHash: NamedHashSchema,
  plannedEntries: PlannedEntriesSchema,
  scope: TrashScopeSchema,
});

/** A new file the device uploads; the primary files it into `folderPath` under a free name. */
const AddFileSchema = strictObject({
  /** A hash of the whole file, checked when the upload arrives and used to find duplicates. */
  contentHash: NamedHashSchema,
  fileName: NameSchema,
  folderPath: FolderPathSchema,
  kind: literal('add-file'),
  sizeBytes: NonNegativeInt,
});

const AnyEditSchema = variant('kind', [
  RateFileSchema,
  ChangeKeywordSchema,
  RenameFileSchema,
  RenameFolderSchema,
  RateFolderSchema,
  TrashSchema,
  AddFileSchema,
]);
export type NoteEdit = InferOutput<typeof AnyEditSchema>;

/** Whether a Trash edit's hash matches its planned entries. Other edits have no plan. */
function hasMatchingPlanHash(edit: NoteEdit): boolean {
  if (edit.kind !== 'trash') {
    return true;
  }
  const paths = edit.plannedEntries.map((entry) => entry.path);
  return hashTrashPlan(paths) === edit.planHash;
}

/** What a note changes. */
export const NoteEditSchema = pipe(
  AnyEditSchema,
  check(hasMatchingPlanHash, 'A Trash plan hash must match its planned entries.'),
);

/** A note: one edit a device made, with who made it, when, and in what order. */
export const NoteSchema = strictObject({
  /** The time the device made the note, on its hybrid logical clock. */
  clock: strictObject({ counter: NonNegativeInt, wallTimeMs: NonNegativeInt }),
  /** The device that made and signed the note. */
  deviceId: NonEmptyShortText,
  edit: NoteEditSchema,
  formatVersion: literal(NOTE_FORMAT_VERSION),
  /** Random, so a note sent again after a dropped connection is recognised and counted once. */
  opId: OpIdSchema,
  /** The device's own count of its notes: 1, 2, 3… with no gaps. */
  sequence: PositiveInt,
});
export type Note = InferOutput<typeof NoteSchema>;
