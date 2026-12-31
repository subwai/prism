import type { AddToFile, FilingResult } from '#notes/uploads/upload-filer';
import type { EntryMove } from '@prism/library';
import type { Rating, TrashPlan, TrashRunSummary } from '@prism/shared';
import type { ByteSlice, TrashScope } from '@prism/sync';

/** A file as a look at it found it: its size and modified time. */
export interface FileState {
  sizeBytes: number;
  modifiedTimeMs: number;
}

/** What is at a library path now: a file, with its state, or a folder. */
export type FoundEntry = ({ kind: 'file' } & FileState) | { kind: 'folder' };

/** A file in Prism's Trash, and its library path there. */
export interface TrashedFile extends FileState {
  trashPath: string;
}

/** What a Trash run did, and where it put each entry, by library paths. */
export interface TrashRunResult {
  summary: TrashRunSummary;
  /** Entries moved out of their folders before the run, so they stay, each before its sidecar. */
  movedOut: EntryMove[];
  /** Entries put in Prism's Trash, and their places there, each before its sidecar. */
  trashed: { from: string; trashPath: string }[];
}

/** What rating an entry wrote. */
export interface RatingWrite {
  /** The bytes written into its own file, or `null` if rewritten whole, or for a folder. */
  changedRanges: ByteSlice[] | null;
  /** The sidecar the rating is in instead, as a RAW photo's is, or `null` if none was written. */
  sidecar: SidecarWrite | null;
}

/** A sidecar a rating was written into. */
export interface SidecarWrite {
  path: string;
  /** The sidecar before, or `null` if the rating made it. */
  before: FileState | null;
  after: FileState;
}

/** The library as the note applier works with it; Prism Host's library runtime provides it. */
export interface NotesLibrary {
  /** Whether the library's folder can be reached now. */
  checkOnline: () => Promise<boolean>;
  /** Hears each time the library's folder can be reached again; returns a function that stops. */
  onBackOnline: (listener: () => void) => () => void;
  /** What is at `path` now, or `null` if nothing is. */
  look: (path: string) => Promise<FoundEntry | null>;
  /**
   * The files in Prism's Trash that were at `path`, one for each time a file there was trashed. It
   * looks at one path in each batch, so it takes as long however many files the Trash holds.
   */
  filesInTrash: (path: string) => Promise<TrashedFile[]>;
  /** The names in the folder at `folderPath` now. */
  namesIn: (folderPath: string) => Promise<string[]>;
  /** How many files, not folders, the catalog holds inside the folder, at any depth. */
  countFilesInside: (folderPath: string) => number;
  /**
   * Rates the file or folder at `path`, or with `null` takes its rating away, and says what it
   * wrote. `path` may be a file's in Prism's Trash, but not a RAW photo's there.
   */
  rate: (path: string, rating: Rating | null) => Promise<RatingWrite>;
  /** The name of the photo's sidecar, its `.xmp` file, or `null` if `path` has none. */
  sidecarNameOf: (path: string) => Promise<string | null>;
  /**
   * Renames the file or folder at `path` to `newName`, a free name in the same folder, and a
   * photo's sidecar with it. Returns the sidecar's move, or `null` if none was renamed.
   */
  rename: (path: string, newName: string) => Promise<EntryMove | null>;
  /**
   * Renames the sidecar of a photo that was renamed just before a crash, if that is still to be
   * done. Returns the sidecar's move, now or before the crash, or `null` if it has none.
   */
  finishSidecarRename: (photo: EntryMove) => Promise<EntryMove | null>;
  /** What moving what `scope` covers to the Trash would move, as the catalog has it now. */
  planTrash: (scope: TrashScope) => Promise<TrashPlan>;
  /**
   * Moves what `plan` sends to the Trash into Prism's Trash, remembering `scope`, and says where
   * each entry went: those moved out of their folders first, and those put in the Trash.
   */
  runTrash: (plan: TrashPlan, scope: TrashScope) => Promise<TrashRunResult>;
  /** Files an uploaded add into its folder; see `UploadFiler`. */
  fileAdd: (add: AddToFile) => Promise<FilingResult>;
  /**
   * Waits for the catalog to hold every write so far, tells clients it changed, and returns its
   * epoch and change number.
   */
  catalogChange: () => Promise<{ changeNumber: number; epoch: string }>;
}
