import { type ExpectedFile, type FileState, isAsExpected } from '#disk/safe-write/file-state';
import type { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import type { LockedFile } from '@prism/fs-native';
import type { ByteChange, ByteRange, PositionedFile } from '@prism/media';

// A change that keeps a file's length, such as a rating in the room a JPEG's XMP leaves for
// edits, is written where the file is, through the one handle opened under the narrow write lock:
//
// 1. Check the file is as the caller saw it: its size and modified time, and its ID if given.
// 2. Work out the bytes to change, reading through the handle.
// 3. Check the bytes about to change are still there. Never a hash of the whole file, which
//    would take seconds for a video.
// 4. Record the old bytes in the journal.
// 5. Write the new bytes, and flush them to disk.
// 6. Move the modified time forward, so whatever looks for changed files by their times sees it.
// 7. Read the bytes back, and delete the journal's record.
//
// Everything goes through the one handle: if another writer swaps a new file in under the same
// name meanwhile, the write lands in the old file, a lost edit rather than a damaged one.

/** The file open under the lock, as a change's plan reads it. */
export interface OpenedFile {
  /** The file, read by position as through a Node `FileHandle`. */
  file: PositionedFile;
  /** Its size in bytes. */
  size: number;
}

/** What a change would write in place, or why it can't be written there. */
export type ChangePlan =
  | {
      kind: 'in-place';
      /** The bytes to change, none if the file already holds the change. */
      changes: ByteChange[];
    }
  | {
      kind: 'not-in-place';
      /** Why, in words. */
      reason: string;
    };

/** A change of a file's bytes that keeps its length. */
export interface InPlaceChange {
  /** The file, by its full path. */
  file: string;
  /** The file as the caller saw it; the change is refused if it no longer is. */
  expected: ExpectedFile;
  /** Works out the bytes to change, reading the file only through `opened`. */
  planChanges: (opened: OpenedFile) => Promise<ChangePlan>;
}

/** How an in-place change through the open file ended. */
export type InPlaceOutcome =
  | {
      /** Written and checked, or already there. */
      kind: 'written';
      /** The bytes it changed, none if the file already held the change. */
      changedRanges: ByteRange[];
      /** The file as the change left it. */
      after: FileState;
    }
  | {
      /** The change can't be written in place; nothing was written. */
      kind: 'needs-new-file';
      reason: string;
    }
  | {
      /** The file isn't as the caller saw it any more; nothing was written. */
      kind: 'file-changed';
      reason: string;
    };

/** One second, by which a write moves the modified time forward if the system didn't. */
const ONE_SECOND_MS = 1000;

/** Up to `length` bytes of `locked` from `position`, as the disk holds them now. */
export async function readBytes(
  locked: LockedFile,
  position: number,
  length: number,
): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await locked.read(bytes, 0, length, position);
  return bytes.subarray(0, bytesRead);
}

/** Whether every change's `side` of bytes is what `locked` holds now. */
export async function holdsBytes(
  locked: LockedFile,
  changes: ByteChange[],
  side: 'before' | 'after',
): Promise<boolean> {
  for (const change of changes) {
    const expected = change[side];
    const now = await readBytes(locked, change.position, expected.length);
    if (!now.equals(expected)) {
      return false;
    }
  }
  return true;
}

/** Writes every change's `side` of bytes through `locked`, and flushes them to disk. */
export async function writeBytes(
  locked: LockedFile,
  changes: ByteChange[],
  side: 'before' | 'after',
): Promise<void> {
  for (const change of changes) {
    const bytes = change[side];
    await locked.write(bytes, 0, bytes.length, change.position);
  }
  await locked.sync();
}

/**
 * Moves the file's modified time forward if the write didn't, as on a disk that keeps it to the
 * second, or for a file whose time was ahead of the clock.
 */
export async function moveModifiedTimeForward(locked: LockedFile, before: FileState) {
  const now = await locked.stat();
  if (now.mtimeMs <= before.mtimeMs) {
    await locked.setModifiedTime(before.mtimeMs + ONE_SECOND_MS);
  }
}

function rangesOf(changes: ByteChange[]): ByteRange[] {
  return changes.map(({ position, after }) => ({ length: after.length, position }));
}

/**
 * Makes `change` through `locked`, the file opened under the narrow write lock, keeping its old
 * bytes in `journal` until the new ones are written and checked. `libraryPath` names the file in
 * the journal. Leaves `locked` open. A failure after the old bytes are recorded leaves the record
 * for recovery to finish or undo.
 */
export async function changeThroughLockedFile({
  locked,
  change,
  journal,
  libraryPath,
}: {
  locked: LockedFile;
  change: InPlaceChange;
  journal: ApplyJournal;
  libraryPath: string;
}): Promise<InPlaceOutcome> {
  const before = await locked.stat();
  if (!isAsExpected(before, change.expected)) {
    return { kind: 'file-changed', reason: 'It changed on disk since it was read.' };
  }
  const plan = await change.planChanges({ file: locked, size: before.size });
  if (plan.kind === 'not-in-place') {
    return { kind: 'needs-new-file', reason: plan.reason };
  }
  if (plan.changes.length === 0) {
    return { after: before, changedRanges: [], kind: 'written' };
  }
  if (!(await holdsBytes(locked, plan.changes, 'before'))) {
    return { kind: 'file-changed', reason: 'The bytes about to change changed on disk.' };
  }
  const entryId = journal.recordInPlace({ before, changes: plan.changes, path: libraryPath });
  await writeBytes(locked, plan.changes, 'after');
  await moveModifiedTimeForward(locked, before);
  if (!(await holdsBytes(locked, plan.changes, 'after'))) {
    throw new Error('The change didn’t read back as it was written.');
  }
  const after = await locked.stat();
  journal.remove(entryId);
  return { after, changedRanges: rangesOf(plan.changes), kind: 'written' };
}
