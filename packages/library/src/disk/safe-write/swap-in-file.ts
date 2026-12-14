import { isNotFound } from '#disk/fs-errors';
import { putAtFreePath } from '#disk/put-at-free-path';
import { asidePathIn } from '#disk/safe-write/aside-folder';
import {
  type ExpectedFile,
  type FileState,
  isAsExpected,
  readFileState,
} from '#disk/safe-write/file-state';
import { flushFoldersOf } from '#disk/safe-write/flush-folders';
import type { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { toLibraryPath } from '#disk/safe-write/library-path';
import { finishNewCopy, newFilePathBeside } from '#disk/safe-write/new-copy';
import { type BusyRetries, retryWhileBusy } from '#disk/safe-write/retry-while-busy';
import { moveWithoutReplacing, readFileId } from '@prism/fs-native';
import { mkdir, rm, unlink } from 'node:fs/promises';
import path from 'node:path';

// A change that alters a file's length can't be written where the file is, so the file is
// written anew beside it and swapped in only once the new copy is whole on disk:
//
// 1. Record the swap in the journal: the file as it is, and where the new copy and the original
//    will go.
// 2. Write the new copy beside the file, under a hidden name, give it the file's creation time
//    and extended attributes (where Finder keeps its tags), put its modified time after the
//    file's, and flush it to disk. Record its file ID, which it keeps once swapped in.
// 3. Just before the swap, check the file is as the journal recorded it, and call the swap off
//    if anyone wrote it since it was read.
// 4. Move the original aside, into the aside folder at the library's root. It is renamed, never
//    copied.
// 5. Move the new copy to the file's name.
// 6. Check the file at the name is the new copy, flush both folders, record that only the
//    original is left to delete, delete it, flush the aside folder, and delete the journal's
//    record. Each flush comes before the journal step that relies on it; see `flush-folders.ts`.
//
// The aside folder is removed again once no swap is using it, so the share connection leaves no
// new folder in the library.
//
// Every move goes through "move without replacing", so the swap never writes over a file. A power
// cut at any step leaves the journal's record and both files on disk, under the names above, and
// never a half-written file; recovery then finishes or undoes the swap. A swap can give the file a
// new file ID, and the result says which, so whatever keeps files by ID can follow it.

/** A change that writes a file anew and swaps the new copy in. */
export interface NewFileSwap {
  /** The file, by its full path. */
  file: string;
  /** The file as the caller saw it; the swap is called off if it no longer is. */
  expected: ExpectedFile;
  /** Writes the whole new copy at `newFile`, and checks it holds what it should. */
  writeNewFile: (newFile: string) => Promise<void>;
}

/** How a swap ended. */
export type SwapOutcome =
  | {
      /** The new copy has the file's name, and the original is gone. */
      kind: 'swapped';
      /** The original's file ID. */
      oldFileId: string;
      /** The file as the swap left it, with the new copy's file ID. */
      after: FileState;
    }
  | {
      /**
       * The new copy has the file's name, but the original couldn't be deleted yet; the journal
       * keeps its record, and the next recovery tries again.
       */
      kind: 'swapped-aside-left';
      oldFileId: string;
      after: FileState;
      /** Where the original is, in the aside folder. */
      asideFile: string;
      /** Why it couldn't be deleted. */
      error: unknown;
    }
  | {
      /** The file isn't as the caller saw it any more; the swap was called off. */
      kind: 'file-changed';
      reason: string;
    }
  | {
      /** Another writer held the file for longer than the retries waited; nothing changed. */
      kind: 'busy';
    };

/** A swap under way: its journal entry and where its files are. */
export interface SwapUnderWay {
  entryId: number;
  /** The file being replaced. */
  file: string;
  /** Where the new copy is written. */
  newFile: string;
  /** Where the original is moved aside to. */
  asideFile: string;
  /** The file as it was when the swap started. */
  before: FileState;
}

/** A swap whose new copy is written whole and flushed. */
export interface WrittenSwap extends SwapUnderWay {
  /** The new copy's file ID. */
  newFileId: string;
}

/** Step 1: records the swap of `file`, as `before` describes it, in `journal`. */
export function startSwap({
  root,
  journal,
  file,
  before,
}: {
  root: string;
  journal: ApplyJournal;
  file: string;
  before: FileState;
}): SwapUnderWay {
  const newFile = newFilePathBeside(file);
  const asideFile = asidePathIn(root);
  const entryId = journal.recordSwap({
    asidePath: toLibraryPath(root, asideFile),
    before,
    newPath: toLibraryPath(root, newFile),
    path: toLibraryPath(root, file),
  });
  return { asideFile, before, entryId, file, newFile };
}

/** Step 2: writes the new copy whole, flushes it, and records its file ID in `journal`. */
export async function writeNewFileBeside(
  swap: SwapUnderWay,
  writeNewFile: NewFileSwap['writeNewFile'],
  journal: ApplyJournal,
): Promise<WrittenSwap> {
  await writeNewFile(swap.newFile);
  const newFileId = await finishNewCopy(swap);
  journal.recordNewFileId(swap.entryId, newFileId);
  return { ...swap, newFileId };
}

/** Step 3: whether the file is still as it was when the swap started. */
async function isUnchangedSinceStart(swap: SwapUnderWay): Promise<boolean> {
  return isAsExpected(await readFileState(swap.file), swap.before);
}

/** Step 4: moves the original into the aside folder. */
export async function moveOriginalAside(
  swap: WrittenSwap,
  retries: BusyRetries,
): Promise<'moved' | 'busy'> {
  const moveAside = async () => {
    await mkdir(path.dirname(swap.asideFile), { recursive: true });
    await moveWithoutReplacing(swap.file, swap.asideFile);
  };
  const moved = await retryWhileBusy(async () => {
    try {
      await moveAside();
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
      // Another writer, such as a Mac over the share, may have removed the folder as empty just
      // before the move, so it is made again, once. If the file itself is gone, this fails too.
      await moveAside();
    }
  }, retries);
  return moved.kind === 'done' ? 'moved' : 'busy';
}

/**
 * Moves the original back from the aside folder after a swap that failed, to its name, or beside
 * it under a free one if another file took the name, so it never stays hidden. Throws in the
 * second case, saying where it is.
 */
async function moveOriginalBack(swap: WrittenSwap) {
  const at = await putAtFreePath(swap.file, (target) =>
    moveWithoutReplacing(swap.asideFile, target),
  );
  // Before the record goes, or a power cut could hide the original again with none.
  await flushFoldersOf(at, swap.asideFile);
  if (at !== swap.file) {
    throw new Error(`Another file took its name. The original is now at ${at}.`);
  }
}

/**
 * Step 5: moves the new copy to the file's name. If it can't, the original goes back to its name
 * and the move's failure is thrown, or `busy` is returned.
 */
export async function moveNewFileIn(
  swap: WrittenSwap,
  retries: BusyRetries,
): Promise<'moved' | 'busy'> {
  let moved;
  try {
    moved = await retryWhileBusy(() => moveWithoutReplacing(swap.newFile, swap.file), retries);
  } catch (error) {
    await moveOriginalBack(swap);
    throw error;
  }
  if (moved.kind === 'busy') {
    await moveOriginalBack(swap);
    return 'busy';
  }
  return 'moved';
}

/**
 * Step 6: checks the new copy has the file's name, records that only the original is left to
 * delete, deletes it, and then the record. An original that can't be deleted keeps its record, so
 * the next recovery tries again.
 */
async function finishSwap(swap: WrittenSwap, journal: ApplyJournal): Promise<SwapOutcome> {
  const after = await readFileState(swap.file);
  if (after.fileId !== swap.newFileId) {
    throw new Error(
      `Another file took its name during the swap. The original is at ${swap.asideFile}.`,
    );
  }
  await flushFoldersOf(swap.file, swap.asideFile);
  journal.recordSwapped(swap.entryId);
  const swapped = { after, oldFileId: swap.before.fileId };
  try {
    await unlink(swap.asideFile);
  } catch (error) {
    return { ...swapped, asideFile: swap.asideFile, error, kind: 'swapped-aside-left' };
  }
  await flushFoldersOf(swap.asideFile);
  journal.remove(swap.entryId);
  return { ...swapped, kind: 'swapped' };
}

/** Calls the swap off before the original moved: deletes the new copy and the record. */
async function callOffSwap(swap: SwapUnderWay, journal: ApplyJournal): Promise<void> {
  await rm(swap.newFile, { force: true });
  journal.remove(swap.entryId);
}

/**
 * Writes a new copy of `request.file` and swaps it in, as the steps at the top of this file say,
 * recording each step in `journal`. Resolves with how it ended; rejects, having changed nothing
 * the journal can't put right, if the new copy can't be written or a move fails.
 */
export async function swapInNewFile({
  request,
  root,
  journal,
  retries,
}: {
  request: NewFileSwap;
  root: string;
  journal: ApplyJournal;
  retries: BusyRetries;
}): Promise<SwapOutcome> {
  // The file as the caller saw it. Whether it still is, is checked just before the swap, which
  // spares a look at the file now.
  const { file, expected } = request;
  const before = { ...expected, fileId: expected.fileId ?? (await readFileId(file)) };
  const swap = startSwap({ before, file, journal, root });
  let written: WrittenSwap;
  try {
    written = await writeNewFileBeside(swap, request.writeNewFile, journal);
  } catch (error) {
    await callOffSwap(swap, journal);
    throw error;
  }
  if (!(await isUnchangedSinceStart(written))) {
    await callOffSwap(written, journal);
    return { kind: 'file-changed', reason: 'It changed on disk since it was read.' };
  }
  if ((await moveOriginalAside(written, retries)) === 'busy') {
    await callOffSwap(written, journal);
    return { kind: 'busy' };
  }
  if ((await moveNewFileIn(written, retries)) === 'busy') {
    await callOffSwap(written, journal);
    return { kind: 'busy' };
  }
  return finishSwap(written, journal);
}
