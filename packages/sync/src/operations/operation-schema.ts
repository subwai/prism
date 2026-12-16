// The operation log: the primary's ordered record of every change it made to its library's
// files, which mirrors pull one way to stay an exact copy. An entry says what happened to the
// files (a file added, changed, moved, deleted, sent to Prism's Trash or put back), not which
// device asked for it: the notes that cause changes stay on the primary.
//
// Entries are numbered 1, 2, 3… with no gaps, and each names the hash of the one before it, so a
// mirror notices at once if an entry is missing, changed or comes from a different log. See
// `operation-text.ts` for how an entry is hashed.

import { BLOCK_CONTENT_HASH_ALGORITHM } from '#blocks/block-hash-table';
import { FilePatchSchema } from '#blocks/file-patch';
import { LibraryPathSchema } from '#paths/path-schemas';
import { NonNegativeInt, PositiveInt } from '#protocol/primitives';
import {
  check,
  finite,
  type InferOutput,
  literal,
  nullable,
  number,
  picklist,
  pipe,
  regex,
  strictObject,
  string,
  variant,
} from 'valibot';

/**
 * The operation format this build writes. It covers the entry fields below and the file patch
 * inside them; changing either one means a new version.
 */
export const OPERATION_FORMAT_VERSION = 1;

/**
 * Every operation format this build can read. A mirror that meets any other stops pulling there,
 * since skipping an entry would leave it different from the primary for good.
 */
export const READABLE_OPERATION_FORMATS: readonly number[] = [OPERATION_FORMAT_VERSION];

/** An entry's hash, `sha256:<hex>`, as `hashOperation` makes it. */
export const OperationHashSchema = pipe(
  string(),
  regex(/^sha256:[0-9a-f]{64}$/u, 'Operation hash must look like "sha256:<64 hex digits>".'),
);

/**
 * A file's content hash in the log: the SHA-256 of its 4 MiB block hashes (see `blocks/`). It
 * names the content as a plain SHA-256 would, but after an in-place edit of a large video it is
 * worked out again from the one or two blocks touched, not by reading all of the file.
 */
const ContentHashSchema = pipe(
  string(),
  regex(
    new RegExp(`^${BLOCK_CONTENT_HASH_ALGORITHM}:[0-9a-f]{64}$`, 'u'),
    `Content hash must look like "${BLOCK_CONTENT_HASH_ALGORITHM}:<64 hex digits>".`,
  ),
);

/** Milliseconds since 1970. A mirror sets its copy's modified time to this. */
const ModifiedTimeSchema = pipe(number(), finite());

/**
 * A file as the primary left it, which a mirror checks its copy against. Its content hash is
 * `null` when the primary never read the file whole before it changed or went away, such as a
 * file that was in the library before the log began: a mirror then knows its copy by its size
 * and modified time, as every Prism connection recognizes files.
 */
export const FileStateSchema = strictObject({
  contentHash: nullable(ContentHashSchema),
  modifiedTimeMs: ModifiedTimeSchema,
  sizeBytes: NonNegativeInt,
});
export type FileState = InferOutput<typeof FileStateSchema>;

/**
 * A file the primary has just written or filed, whose content hash it always knows, since a
 * mirror checks the bytes it pulls against it.
 */
const HashedFileStateSchema = strictObject({
  contentHash: ContentHashSchema,
  modifiedTimeMs: ModifiedTimeSchema,
  sizeBytes: NonNegativeInt,
});
export type HashedFileState = InferOutput<typeof HashedFileStateSchema>;

/**
 * What a move, delete, Trash or Put Back acted on. A folder's operation covers everything in it,
 * as one entry, and says how many files that was, since the mass-change pause counts files.
 */
const TargetSchema = variant('kind', [
  /** One file, as it was just before the operation, so a mirror moves the right file. */
  strictObject({ file: FileStateSchema, kind: literal('file') }),
  strictObject({ fileCount: NonNegativeInt, kind: literal('folder') }),
]);
export type OperationTarget = InferOutput<typeof TargetSchema>;

const AddFileSchema = strictObject({
  file: HashedFileStateSchema,
  kind: literal('add-file'),
  path: LibraryPathSchema,
});

/** A new, empty folder. A folder that comes with files arrives with its first file's add. */
const AddFolderSchema = strictObject({
  kind: literal('add-folder'),
  path: LibraryPathSchema,
});

/** A file's content changed where it is. */
const ChangeFileSchema = strictObject({
  after: HashedFileStateSchema,
  /** The file the change applies to. A mirror whose copy differs pulls the whole file. */
  before: FileStateSchema,
  kind: literal('change-file'),
  /** The bytes that changed, or `null` to pull the whole file. */
  patch: nullable(FilePatchSchema),
  path: LibraryPathSchema,
});

/** A rename or a move, of a file or of a whole folder. */
const MoveSchema = strictObject({
  fromPath: LibraryPathSchema,
  kind: literal('move'),
  target: TargetSchema,
  toPath: LibraryPathSchema,
});

/** Deleted for good: emptied from the Trash, or deleted outside Prism. */
const DeleteSchema = strictObject({
  kind: literal('delete'),
  path: LibraryPathSchema,
  target: TargetSchema,
});

/** Moved into Prism's Trash, at `trashPath` inside it. */
const TrashSchema = strictObject({
  fromPath: LibraryPathSchema,
  kind: literal('trash'),
  target: TargetSchema,
  trashPath: LibraryPathSchema,
});

/** Moved from Prism's Trash back to `toPath`. */
const PutBackSchema = strictObject({
  kind: literal('put-back'),
  target: TargetSchema,
  toPath: LibraryPathSchema,
  trashPath: LibraryPathSchema,
});

const AnyChangeSchema = variant('kind', [
  AddFileSchema,
  AddFolderSchema,
  ChangeFileSchema,
  MoveSchema,
  DeleteSchema,
  TrashSchema,
  PutBackSchema,
]);
export type OperationChange = InferOutput<typeof AnyChangeSchema>;

/** Whether a file change's patch goes from its size before to its size after. Others have none. */
function patchFitsSizes(change: OperationChange): boolean {
  if (change.kind !== 'change-file' || change.patch === null) {
    return true;
  }
  return (
    change.patch.sizeBeforeBytes === change.before.sizeBytes &&
    change.patch.sizeAfterBytes === change.after.sizeBytes
  );
}

/** What an operation did to the library's files. */
const OperationChangeSchema = pipe(
  AnyChangeSchema,
  check(patchFitsSizes, "A change's patch must go from its size before to its size after."),
);

const EntryFieldsSchema = strictObject({
  change: OperationChangeSchema,
  /**
   * Which run of the log this entry belongs to. It goes up only when an owner promotes a
   * mirror while the primary is dead, since that mirror may lack the old primary's last
   * entries, and the log carries on from where the mirror was.
   */
  epoch: PositiveInt,
  formatVersion: literal(OPERATION_FORMAT_VERSION),
  /** The hash of the entry numbered one less, or `null` for the very first entry. */
  previousHash: nullable(OperationHashSchema),
  /** The primary number of the host that wrote the entry; see `primary/`. */
  primaryNumber: PositiveInt,
  /** When the primary logged the entry, in its wall-clock milliseconds since 1970. */
  recordedAtMs: NonNegativeInt,
  /** The entry's place in the log: 1, 2, 3… with no gaps, across epochs too. */
  sequence: PositiveInt,
  /**
   * `prism` for a change Prism made (an applied note, a filed upload, an emptied Trash);
   * `outside` for one the primary's watcher found, made by another app or person.
   */
  source: picklist(['prism', 'outside']),
});

/** The first entry has nothing before it, and every later one names the entry before it. */
function linksToPreviousEntry(entry: InferOutput<typeof EntryFieldsSchema>): boolean {
  return entry.sequence === 1 ? entry.previousHash === null : entry.previousHash !== null;
}

/** One entry of the operation log. */
export const OperationEntrySchema = pipe(
  EntryFieldsSchema,
  check(linksToPreviousEntry, 'Only the first entry may have no previous hash.'),
);
export type OperationEntry = InferOutput<typeof OperationEntrySchema>;
