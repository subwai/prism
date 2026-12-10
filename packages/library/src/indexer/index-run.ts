import type { ReadError } from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/** The reads of the folders a view shows, as they go. */
export interface IndexRun {
  /** Settles once every folder of the scope has been read. */
  done: Promise<unknown>;
  finished: boolean;
  errors: ReadError[];
  /** Why the scope's own folder could not be read. */
  error: string | null;
}

/** How a walk reads the folders of its scope. */
export interface IndexOptions {
  /**
   * Reads every folder in full, as a refresh does. Otherwise only the scope's own folder is
   * always read, because it is on screen. A folder inside it is skipped if it is unchanged (see
   * `FolderTimes`), so a file rewritten in place there is only found when the folder is read some
   * other way: when it is opened, by a full read, or by the watcher.
   */
  fullRead?: boolean;
}

/** A read of one folder: what could not be read, and the folders found inside it. */
export interface FolderRead {
  subfolders: string[];
  errors: ReadError[];
  error: string | null;
  /** Nothing is there any more, as when the folder was moved, renamed or deleted. */
  missing: boolean;
}
