// A change to the library that is still to be logged. The note applier writes one in the same
// transaction as the note's result, with only what it knew while applying: the paths and the
// sizes and modified times it left. The operation logger later reads the files' content hashes
// and turns it into an operation-log entry; see `operation-logger.ts`.
//
// Kept as JSON in `host.db`. Only this host reads it back, and only until it is logged, but a
// build that meets a version it doesn't know stops rather than guessing.

/** A file's size and modified time as a look at it found them. */
export interface SeenFile {
  sizeBytes: number;
  modifiedTimeMs: number;
}

/** What a move or a Trash run acted on: one file as it was, or a folder and its files. */
export type PendingTarget =
  | { file: SeenFile; kind: 'file' }
  | { fileCount: number; kind: 'folder' };

/** A run of bytes written into a file: where it starts, and how many bytes it covers. */
export interface ChangedByteRange {
  offset: number;
  length: number;
}

/** One change, by kind. Library paths use `/` between names. */
export type PendingChange =
  /** A file filed into the library, as the filing left it. */
  | { file: SeenFile; kind: 'file-added'; path: string }
  /** A new empty folder created in the library. */
  | { kind: 'folder-added'; path: string }
  /**
   * A file's bytes written where it is, such as a rating. `changedRanges` holds the exact ranges
   * Prism wrote (for building a patch without reading the whole file), or is omitted when unknown.
   */
  | {
      after: SeenFile;
      before: SeenFile;
      changedRanges?: ChangedByteRange[];
      kind: 'file-written';
      path: string;
    }
  /** A file or folder renamed or moved. */
  | { fromPath: string; kind: 'moved'; target: PendingTarget; toPath: string }
  /** A file or folder deleted for good (for example outside Prism). */
  | { kind: 'deleted'; path: string; target: PendingTarget }
  /** A file or folder moved into Prism's Trash, at `trashPath`. */
  | { fromPath: string; kind: 'trashed'; target: PendingTarget; trashPath: string };

/** A change and who made it. */
export interface PendingOperation {
  change: PendingChange;
  /** `prism` for a change Prism made; `outside` for one the watcher found. */
  source: 'outside' | 'prism';
}

/** This build's version of the JSON form. */
const PENDING_FORMAT_VERSION = 1;

export function encodePendingOperation(operation: PendingOperation): string {
  return JSON.stringify({ ...operation, version: PENDING_FORMAT_VERSION });
}

/** Reads a change back. Throws for a version this build doesn't know. */
export function decodePendingOperation(json: string): PendingOperation {
  const { version, ...operation } = JSON.parse(json) as PendingOperation & { version: number };
  if (version !== PENDING_FORMAT_VERSION) {
    throw new Error(`A change waiting to be logged has a format this build doesn't know.`);
  }
  return operation;
}
