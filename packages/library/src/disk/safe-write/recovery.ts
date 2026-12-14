import { isNotFound } from '#disk/fs-errors';
import { putAtFreePath } from '#disk/put-at-free-path';
import { readFileStateIfThere } from '#disk/safe-write/file-state';
import { flushFoldersOf } from '#disk/safe-write/flush-folders';
import {
  holdsBytes,
  moveModifiedTimeForward,
  readBytes,
  writeBytes,
} from '#disk/safe-write/in-place-change';
import type { ApplyJournal, JournalEntry } from '#disk/safe-write/journal/apply-journal';
import { fromLibraryPath, toLibraryPath } from '#disk/safe-write/library-path';
import { type BusyRetries, retryWhileBusy } from '#disk/safe-write/retry-while-busy';
import { type LockedFile, moveWithoutReplacing, openWithWriteLock } from '@prism/fs-native';
import type { ByteChange } from '@prism/media';
import { rm } from 'node:fs/promises';

// After a crash or power cut, the journal holds a record of each change that was under way. For
// each one, recovery looks at the disk, works out how far the change got, and finishes it or
// undoes it, so no file is left half-changed. It never guesses: a file someone else changed since
// is left as they left it, and the change counts as lost.
//
// Run it only while the library's folder can be reached: on an offline share every file looks
// gone, and a change can't be told from no change.

/** What recovery did with one unfinished change, by the file's library path. */
export type RecoveryOutcome =
  | {
      /** The new bytes were all written; only the modified time needed moving forward. */
      kind: 'written';
      path: string;
    }
  | {
      /** The new copy is in the file's place. */
      kind: 'swapped';
      path: string;
      /** The original's file ID. */
      oldFileId: string;
      /** The new copy's file ID, which the file has now. */
      newFileId: string;
    }
  | {
      /** The file is as it was before the change, which counts as not made. */
      kind: 'undone';
      path: string;
    }
  | {
      /** Someone else changed the file since; it is left as they left it, and the change is lost. */
      kind: 'changed-since';
      path: string;
    }
  | {
      /** Nothing is at the file's path any more. */
      kind: 'gone';
      path: string;
    }
  | {
      /** Another file took the name while the original was aside, so the original is beside it. */
      kind: 'original-beside';
      path: string;
      /** Where the original is now, as a library path. */
      besidePath: string;
    }
  | {
      /** Another writer held the file throughout; its record is kept for the next recovery. */
      kind: 'busy';
      path: string;
    }
  | {
      /** The disk refused a step; its record is kept for the next recovery. */
      kind: 'failed';
      path: string;
      error: unknown;
    };

/** Where an in-place change's bytes stand on disk now. */
type BytesOnDisk = 'before' | 'after' | 'torn' | 'other';

/**
 * Whether each byte of every change is its old byte or its new one: a write a crash stopped
 * partway leaves some of each, while another writer's change leaves bytes that are neither.
 */
async function isTorn(locked: LockedFile, changes: ByteChange[]): Promise<boolean> {
  for (const { position, before, after } of changes) {
    const now = await readBytes(locked, position, before.length);
    if (
      now.length !== before.length ||
      now.some((byte, index) => byte !== before[index] && byte !== after[index])
    ) {
      return false;
    }
  }
  return true;
}

async function bytesOnDisk(locked: LockedFile, changes: ByteChange[]): Promise<BytesOnDisk> {
  if (await holdsBytes(locked, changes, 'after')) {
    return 'after';
  }
  if (await holdsBytes(locked, changes, 'before')) {
    return 'before';
  }
  return (await isTorn(locked, changes)) ? 'torn' : 'other';
}

/** Finishes or undoes an in-place change, through the file opened under the lock. */
async function recoverInPlace(
  locked: LockedFile,
  entry: Extract<JournalEntry, { kind: 'in-place' }>,
): Promise<RecoveryOutcome> {
  const { path, before, changes } = entry;
  const now = await locked.stat();
  if (now.fileId !== before.fileId || now.size !== before.size) {
    return { kind: 'changed-since', path };
  }
  switch (await bytesOnDisk(locked, changes)) {
    case 'after': {
      await moveModifiedTimeForward(locked, before);
      return { kind: 'written', path };
    }
    case 'before': {
      return { kind: 'undone', path };
    }
    case 'torn': {
      await writeBytes(locked, changes, 'before');
      return { kind: 'undone', path };
    }
    default: {
      return { kind: 'changed-since', path };
    }
  }
}

/** Opens the in-place change's file under the lock and finishes or undoes the change. */
async function recoverInPlaceEntry(
  root: string,
  entry: Extract<JournalEntry, { kind: 'in-place' }>,
  retries: BusyRetries,
): Promise<RecoveryOutcome> {
  let opened;
  try {
    opened = await retryWhileBusy(
      () => openWithWriteLock(fromLibraryPath(root, entry.path)),
      retries,
    );
  } catch (error) {
    if (isNotFound(error)) {
      return { kind: 'gone', path: entry.path };
    }
    throw error;
  }
  if (opened.kind === 'busy') {
    return { kind: 'busy', path: entry.path };
  }
  try {
    return await recoverInPlace(opened.value, entry);
  } finally {
    await opened.value.close();
  }
}

/** Deletes the original of a swap that is done, unless it is gone already. */
async function deleteOriginal(
  root: string,
  entry: Extract<JournalEntry, { kind: 'delete-original' }>,
): Promise<RecoveryOutcome> {
  const asideFile = fromLibraryPath(root, entry.asidePath);
  await rm(asideFile, { force: true });
  await flushFoldersOf(asideFile);
  const { before, newFileId, path } = entry;
  return { kind: 'swapped', newFileId, oldFileId: before.fileId, path };
}

/**
 * Moves a swap's original out of the aside folder, to its own name, or beside it under a free one
 * if another file has the name, where the library lists it.
 */
async function putOriginalBack(
  root: string,
  entry: Extract<JournalEntry, { kind: 'swap' }>,
): Promise<RecoveryOutcome> {
  const { path } = entry;
  const file = fromLibraryPath(root, path);
  const asideFile = fromLibraryPath(root, entry.asidePath);
  const at = await putAtFreePath(file, (target) => moveWithoutReplacing(asideFile, target));
  await rm(fromLibraryPath(root, entry.newPath), { force: true });
  await flushFoldersOf(at, asideFile);
  return at === file
    ? { kind: 'undone', path }
    : { besidePath: toLibraryPath(root, at), kind: 'original-beside', path };
}

/**
 * Finishes or undoes a swap, by which of its three files are on disk: the file's own name, the
 * new copy beside it, and the original in the aside folder.
 */
async function recoverSwap(
  root: string,
  entry: Extract<JournalEntry, { kind: 'swap' }>,
  journal: ApplyJournal,
): Promise<RecoveryOutcome> {
  const { path, newFileId } = entry;
  const file = fromLibraryPath(root, path);
  const newFile = fromLibraryPath(root, entry.newPath);
  const asideFile = fromLibraryPath(root, entry.asidePath);
  const [atName, atNewFile, atAside] = await Promise.all([
    readFileStateIfThere(file),
    readFileStateIfThere(newFile),
    readFileStateIfThere(asideFile),
  ]);
  const isNewCopyWaiting = newFileId !== null && atNewFile?.fileId === newFileId;

  if (atAside !== null && atName === null && isNewCopyWaiting) {
    // Stopped between the two moves, with the new copy written whole: it goes in.
    await moveWithoutReplacing(newFile, file);
    await flushFoldersOf(file, asideFile);
    journal.recordSwapped(entry.id);
    return deleteOriginal(root, { ...entry, kind: 'delete-original', newFileId });
  }
  if (newFileId !== null && atName?.fileId === newFileId) {
    // The new copy is in: only the original is left to delete, if it isn't already.
    journal.recordSwapped(entry.id);
    return deleteOriginal(root, { ...entry, kind: 'delete-original', newFileId });
  }
  if (atAside !== null) {
    return putOriginalBack(root, entry);
  }
  // The original never moved aside.
  await rm(newFile, { force: true });
  return atName === null ? { kind: 'gone', path } : { kind: 'undone', path };
}

/** What recovery works on: the library at `root`, what `journal` records, and how to retry. */
interface Recovery {
  root: string;
  journal: ApplyJournal;
  retries: BusyRetries;
}

/** Finishes or undoes one unfinished change. */
function settleEntry({ root, journal, retries }: Recovery, entry: JournalEntry) {
  switch (entry.kind) {
    case 'in-place': {
      return recoverInPlaceEntry(root, entry, retries);
    }
    case 'swap': {
      return recoverSwap(root, entry, journal);
    }
    case 'delete-original': {
      return deleteOriginal(root, entry);
    }
    default: {
      // Never reached: TypeScript stops the build here if a kind is added without its own case.
      return entry satisfies never;
    }
  }
}

/** Settles one unfinished change, or says why the disk refused. */
async function recoverEntry(recovery: Recovery, entry: JournalEntry): Promise<RecoveryOutcome> {
  try {
    return await settleEntry(recovery, entry);
  } catch (error) {
    return { error, kind: 'failed', path: entry.path };
  }
}

/**
 * Finishes or undoes every change a writer that is gone left in `journal`, in the library at
 * `root`, and deletes each record once its file is settled. A change still busy, or that the disk
 * refused, keeps its record for next time and doesn't hold up the others. Resolves with what was
 * done with each.
 */
export async function recoverUnfinishedWrites(recovery: Recovery): Promise<RecoveryOutcome[]> {
  const { journal } = recovery;
  const outcomes: RecoveryOutcome[] = [];
  for (const entry of journal.leftOver()) {
    const outcome = await recoverEntry(recovery, entry);
    if (outcome.kind !== 'busy' && outcome.kind !== 'failed') {
      journal.remove(entry.id);
    }
    outcomes.push(outcome);
  }
  return outcomes;
}
