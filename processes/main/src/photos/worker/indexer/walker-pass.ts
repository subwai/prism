import {
  type FolderState,
  type FolderStates,
  TO_CHECK,
  TO_READ,
} from '#photos/worker/indexer/folder-states';
import type { FullReadDue } from '#photos/worker/indexer/full-read-due';
import type { WalkLane } from '#photos/worker/indexer/walk-lane';
import type { Walks } from '#photos/worker/indexer/walks';
import type { LastFolderRead } from '@prism/catalog';
import type { FolderCheck } from '@prism/shared';

/**
 * One pass of the library's walker over every folder:
 * - a `check` looks at the folder times of each folder due, and reads those that changed;
 * - a `full read` reads every folder in full, for what folder times miss.
 */
export interface Pass {
  kind: 'check' | 'full read';
  /** Whether it is a full read begun afresh this session, which reads every folder. */
  isFresh: boolean;
  /** The folders it looks at, in turn. */
  lane: WalkLane;
  /** How many folders of the lane it has finished looking at. */
  looked: number;
  /** Its count in the status bar. */
  progress: ReturnType<Walks['start']>;
}

/** How many folders `pass` has looked at, of how many it has found. */
function progressOf(pass: Pass): { found: number; looked: number } {
  return { found: pass.lane.size, looked: pass.looked + pass.lane.skipped };
}

/** Shows in the status bar how far `pass` has got. */
export function showProgress(pass: Pass): void {
  const { found, looked } = progressOf(pass);
  pass.progress.progress(looked, found);
}

/** How `pass` ended at `endedMs`, for the status bar once no pass is under way. */
export function lastCheckOf(pass: Pass, complete: boolean, endedMs: number): FolderCheck {
  return { complete, endedMs, fullRead: pass.kind === 'full read', ...progressOf(pass) };
}

/** Whether a folder whose last complete read began at `readMs` was read since `sinceMs`. */
function isReadSince(readMs: number | null, sinceMs: number) {
  return readMs !== null && readMs >= sinceMs;
}

/**
 * The state a folder the catalog lists takes as a launch's walk begins: to read if a full read is
 * due and has not read it yet; to check otherwise. A folder without folder times is checked too,
 * which reads it, unless it is one SMB can't look up; see `isUnchanged`.
 */
function stateOnLaunch(due: FullReadDue, { readMs }: LastFolderRead): FolderState {
  switch (due.kind) {
    case 'none': {
      return TO_CHECK;
    }
    case 'resume': {
      return isReadSince(readMs, due.startedMs)
        ? { checkedMs: readMs ?? 0, kind: 'checked' }
        : TO_READ;
    }
    default: {
      return TO_READ;
    }
  }
}

/**
 * The folders a full read taken up again reads: all but those the catalog says were read to the
 * end since it began, wherever they were read.
 */
function foldersNotReadSince(states: FolderStates, sinceMs: number): string[] {
  return [...states.ids()].filter((id) => !isReadSince(states.readMsOf(id), sinceMs));
}

/** The pass a walk begins with. */
interface FirstPass {
  kind: Pass['kind'];
  isFresh: boolean;
  /** When the full read it makes began, to note in the catalog; `null` for a check. */
  fullReadStartedMs: number | null;
}

/**
 * Adds the folders of the catalog's `listing` to `states`, and marks due those the pass a walk
 * begins with looks at, as the full read `due` says: a check looks at every folder whose times
 * it has not looked at this session, and reads the library's own folder in full, as the window
 * shows it; a full read taken up again reads those not read since it began; a new one, all.
 */
export function markDueAsWalkBegins(
  states: FolderStates,
  listing: LastFolderRead[],
  due: FullReadDue,
  nowMs: number,
): FirstPass {
  states.add(listing, (lastRead) => stateOnLaunch(due, lastRead));
  switch (due.kind) {
    case 'none': {
      states.markToRead(['.']);
      return { fullReadStartedMs: null, isFresh: false, kind: 'check' };
    }
    case 'resume': {
      states.markToRead(foldersNotReadSince(states, due.startedMs));
      return { fullReadStartedMs: due.startedMs, isFresh: false, kind: 'full read' };
    }
    default: {
      states.markToRead();
      return { fullReadStartedMs: nowMs, isFresh: true, kind: 'full read' };
    }
  }
}
