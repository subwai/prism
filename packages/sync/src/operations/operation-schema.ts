// The operation log: the primary's ordered record of every change it made to its library's
// files, which mirrors pull one way to stay an exact copy. An entry says what happened to the
// files (a file added, changed, moved, deleted, sent to Prism's Trash or put back), not which
// device asked for it: the notes that cause changes stay on the primary.
//
// Entries are numbered 1, 2, 3… with no gaps, so a mirror notices at once if one is missing. No entry
// says anything about a file's bytes: a mirror knows a version of a file by its size and modified
// time, as every Prism connection does, so logging a change never reads the file.

import { ChangedRangesSchema, rangesFitSizes } from '#operations/changed-ranges';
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
 * The operation format this build writes. Changing any of the entry fields below means a new
 * version. Version 1, which only development builds wrote, also carried content hashes.
 */
export const OPERATION_FORMAT_VERSION = 2;

/**
 * Every operation format this build can read. A mirror that meets any other stops pulling there,
 * since skipping an entry would leave it different from the primary for good.
 */
export const READABLE_OPERATION_FORMATS: readonly number[] = [OPERATION_FORMAT_VERSION];

/**
 * An entry's hash, `sha256:<hex>`, as `hashOperation` makes it. A signed primary record names the
 * log's last entry by it.
 */
export const OperationHashSchema = pipe(
  string(),
  regex(/^sha256:[0-9a-f]{64}$/u, 'Operation hash must look like "sha256:<64 hex digits>".'),
);

/** Milliseconds since 1970. A mirror sets its copy's modified time to this. */
const ModifiedTimeSchema = pipe(number(), finite());

/** One version of a file, as the primary left it. */
const FileStateSchema = strictObject({
  modifiedTimeMs: ModifiedTimeSchema,
  sizeBytes: NonNegativeInt,
});
export type FileState = InferOutput<typeof FileStateSchema>;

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
  file: FileStateSchema,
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
  after: FileStateSchema,
  /** The file the change applies to. A mirror whose copy differs pulls the whole file. */
  before: FileStateSchema,
  /** The only bytes that changed, or `null` to pull the whole file. */
  changedRanges: nullable(ChangedRangesSchema),
  kind: literal('change-file'),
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

/** Whether a file change's ranges lead from its size before to its size after. Others have none. */
function rangesFitChange(change: InferOutput<typeof AnyChangeSchema>): boolean {
  if (change.kind !== 'change-file' || change.changedRanges === null) {
    return true;
  }
  const sizes = { afterBytes: change.after.sizeBytes, beforeBytes: change.before.sizeBytes };
  return rangesFitSizes(change.changedRanges, sizes);
}

/** What an operation did to the library's files. */
const OperationChangeSchema = pipe(
  AnyChangeSchema,
  check(rangesFitChange, "A change's ranges must lead from its size before to its size after."),
);

/** One entry of the operation log. */
export const OperationEntrySchema = strictObject({
  change: OperationChangeSchema,
  /**
   * Which run of the log this entry belongs to. It goes up only when an owner promotes a
   * mirror while the primary is dead, since that mirror may lack the old primary's last
   * entries, and the log carries on from where the mirror was.
   */
  epoch: PositiveInt,
  formatVersion: literal(OPERATION_FORMAT_VERSION),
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

export type OperationEntry = InferOutput<typeof OperationEntrySchema>;
