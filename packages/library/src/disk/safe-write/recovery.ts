import { isNotFound } from '#disk/fs-errors';
import type { ApplyJournal, JournalEntry } from '#disk/safe-write/apply-journal';
import { readFileStateIfThere } from '#disk/safe-write/file-state';
import {
  holdsBytes,
  moveModifiedTimeForward,
  readBytes,
  writeBytes,
} from '#disk/safe-write/in-place-change';
import { fromLibraryPath } from '#disk/safe-write/library-path';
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
      /** Another file took the name while the original was aside; the original is kept there. */
      kind: 'left-aside';
      path: string;
      /** Where the original is, by its full path. */
      asideFile: string;
    }
  | {
      /** Another writer held the file throughout; its record is kept for the next recovery. */
      kind: 'busy';
      path: string;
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

/**
 * Finishes or undoes a swap, by which of its three files are on disk: the file's own name, the
 * new copy beside it, and the original in the aside folder.
 */
async function recoverSwap(
  root: string,
  entry: Extract<JournalEntry, { kind: 'swap' }>,
): Promise<RecoveryOutcome> {
  const { path, before, newFileId } = entry;
  const file = fromLibraryPath(root, path);
  const newFile = fromLibraryPath(root, entry.newPath);
  const asideFile = fromLibraryPath(root, entry.asidePath);
  const [atName, atNewFile, atAside] = await Promise.all([
    readFileStateIfThere(file),
    readFileStateIfThere(newFile),
    readFileStateIfThere(asideFile),
  ]);
  const swappedTo = (id: string): RecoveryOutcome => ({
    kind: 'swapped',
    newFileId: id,
    oldFileId: before.fileId,
    path,
  });

  if (atAside === null) {
    // The original never moved aside, or the swap was done and the original deleted.
    if (newFileId !== null && atName?.fileId === newFileId) {
      return swappedTo(newFileId);
    }
    await rm(newFile, { force: true });
    return atName === null ? { kind: 'gone', path } : { kind: 'undone', path };
  }
  if (atName === null) {
    // Stopped between the two moves: the new copy, if written whole, goes in; else the original goes back.
    if (newFileId !== null && atNewFile?.fileId === newFileId) {
      await moveWithoutReplacing(newFile, file);
      await rm(asideFile);
      return swappedTo(newFileId);
    }
    await moveWithoutReplacing(asideFile, file);
    await rm(newFile, { force: true });
    return { kind: 'undone', path };
  }
  if (newFileId !== null && atName.fileId === newFileId) {
    await rm(asideFile);
    return swappedTo(newFileId);
  }
  await rm(newFile, { force: true });
  return { asideFile, kind: 'left-aside', path };
}

/** Finishes or undoes one unfinished change. */
function recoverEntry(root: string, entry: JournalEntry, retries: BusyRetries) {
  switch (entry.kind) {
    case 'in-place': {
      return recoverInPlaceEntry(root, entry, retries);
    }
    case 'swap': {
      return recoverSwap(root, entry);
    }
    default: {
      // Never reached: TypeScript stops the build here if a kind is added without its own case.
      return entry satisfies never;
    }
  }
}

/**
 * Finishes or undoes every change a writer that is gone left in `journal`, in the library at
 * `root`, and deletes each record once its file is settled. A change still busy keeps its record
 * for next time. Resolves with what was done with each.
 */
export async function recoverUnfinishedWrites({
  root,
  journal,
  retries,
}: {
  root: string;
  journal: ApplyJournal;
  retries: BusyRetries;
}): Promise<RecoveryOutcome[]> {
  const outcomes: RecoveryOutcome[] = [];
  for (const entry of journal.leftOver()) {
    const outcome = await recoverEntry(root, entry, retries);
    if (outcome.kind !== 'busy') {
      journal.remove(entry.id);
    }
    outcomes.push(outcome);
  }
  return outcomes;
}
