import type { HostDatabase } from '#database/open';
import { isInState } from '#mirror/files/file-state';
import { removeFromLibrary } from '#mirror/files/kept-files';
import { moveEntry } from '#mirror/files/move-entry';
import { patchFile } from '#mirror/files/patch-file';
import type { Mirror } from '#mirror/mirror';
import {
  deleteMissingFiles,
  findMissingFile,
  hasMissingFiles,
  moveMissingFiles,
  saveMissingFile,
} from '#repositories/missing-files';
import { isThere } from '@prism/library';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNameTaken } from '@prism/shared/fs-errors';
import {
  type FileState,
  isSameFileVersion,
  type OperationChange,
  type OperationTarget,
  type SyncTransportClient,
} from '@prism/sync';
import { mkdir } from 'node:fs/promises';

// Applying one entry of the primary's log takes two steps: first the change to the library's
// files, then what it means for the list of missing files, in the transaction that records the
// entry as applied. If Prism stops in between, the first step runs again, so each change to the
// files leaves alone what is already done.

/** What a log entry means for the list of files the mirror hasn't copied yet. */
export type MissingFilesUpdate =
  | { kind: 'none' }
  /** The file is on the primary, and still has to be copied. */
  | { file: FileState; kind: 'add'; path: string }
  /** Nothing at `path` has to be copied any more. */
  | { kind: 'remove'; path: string }
  | { from: string; kind: 'move'; to: string };

/** The log moves a folder this mirror never had, so it can't say what the folder holds. */
export interface UnknownFolder {
  kind: 'unknown-folder';
}

/** The first step: makes the library's files match `change`, but for files still to be copied. */
export async function applyToLibrary(
  mirror: Mirror,
  options: { change: OperationChange; client: SyncTransportClient; signal: AbortSignal },
): Promise<MissingFilesUpdate | UnknownFolder> {
  const { change, client, signal } = options;
  switch (change.kind) {
    case 'add-file': {
      return needFile(mirror, { file: change.file, path: change.path });
    }
    case 'add-folder': {
      await mkdir(fileOfEntry(mirror.folder, change.path), { recursive: true });
      return { kind: 'none' };
    }
    case 'change-file': {
      if (await patchFile(mirror, { change, client, signal })) {
        return { kind: 'remove', path: change.path };
      }
      return needFile(mirror, { file: change.after, path: change.path });
    }
    case 'move': {
      return moveInLibrary(mirror, {
        from: change.fromPath,
        target: change.target,
        to: change.toPath,
      });
    }
    case 'trash': {
      return moveInLibrary(mirror, {
        from: change.fromPath,
        target: change.target,
        to: change.trashPath,
      });
    }
    case 'put-back': {
      return moveInLibrary(mirror, {
        from: change.trashPath,
        target: change.target,
        to: change.toPath,
      });
    }
    case 'delete': {
      await removeFromLibrary(mirror, change.path);
      return { kind: 'remove', path: change.path };
    }
    // No default
  }
}

/** The second step: brings the list of missing files up to date with the entry `loggedSequence`. */
export function updateMissingFiles(
  db: HostDatabase,
  update: MissingFilesUpdate,
  loggedSequence: number,
): void {
  switch (update.kind) {
    case 'none': {
      break;
    }
    case 'add': {
      saveMissingFile(db, { ...update.file, loggedSequence, path: update.path });
      break;
    }
    case 'remove': {
      deleteMissingFiles(db, update.path);
      break;
    }
    case 'move': {
      deleteMissingFiles(db, update.to);
      moveMissingFiles(db, update);
      break;
    }
    // No default
  }
}

/**
 * What it means for the missing files that the primary has `file` at `path`: it still has to be
 * copied, unless the library holds it already.
 */
export async function needFile(
  mirror: Mirror,
  { file, path }: { file: FileState; path: string },
): Promise<MissingFilesUpdate> {
  const isCopied = await isInState(fileOfEntry(mirror.folder, path), file);
  return isCopied ? { kind: 'remove', path } : { file, kind: 'add', path };
}

/** A move, a Trash or a Put Back: something goes from one library path to another. */
interface Move {
  from: string;
  target: OperationTarget;
  to: string;
}

function moveInLibrary(
  mirror: Mirror,
  { from, target, to }: Move,
): Promise<MissingFilesUpdate | UnknownFolder> {
  switch (target.kind) {
    case 'file': {
      return moveFile(mirror, { file: target.file, from, to });
    }
    case 'folder': {
      return moveFolder(mirror, { fileCount: target.fileCount, from, to });
    }
    // No default
  }
}

/**
 * Moves a file, which may still be missing. After a comparison with the primary, the log repeats
 * moves the mirror already has, and by then another file may be at `from`: that one stays.
 */
async function moveFile(
  mirror: Mirror,
  { file, from, to }: { file: FileState; from: string; to: string },
): Promise<MissingFilesUpdate> {
  const missing = findMissingFile(mirror.db, from);
  const source = fileOfEntry(mirror.folder, from);
  const isAtSource = missing ? isSameFileVersion(missing, file) : await isInState(source, file);
  if (!isAtSource) {
    return needFile(mirror, { file, path: to });
  }
  if (await isThere(source)) {
    await moveReplacing(mirror, { from, to });
  }
  return { from, kind: 'move', to };
}

/** Moves a folder, some or all of whose files may still be missing. */
async function moveFolder(
  mirror: Mirror,
  { fileCount, from, to }: { fileCount: number; from: string; to: string },
): Promise<MissingFilesUpdate | UnknownFolder> {
  if (await isThere(fileOfEntry(mirror.folder, from))) {
    await moveReplacing(mirror, { from, to });
    return { from, kind: 'move', to };
  }
  if (hasMissingFiles(mirror.db, from)) {
    return { from, kind: 'move', to };
  }
  const destination = fileOfEntry(mirror.folder, to);
  if (fileCount === 0) {
    await mkdir(destination, { recursive: true });
    return { kind: 'none' };
  }
  // Moved already: before Prism stopped, or when the mirror compared itself with the primary.
  const isMoved = hasMissingFiles(mirror.db, to) || (await isThere(destination));
  return { kind: isMoved ? 'none' : 'unknown-folder' };
}

/** Moves what is at `from` to `to`, and takes what is there out of the library first. */
async function moveReplacing(
  mirror: Mirror,
  { from, to }: { from: string; to: string },
): Promise<void> {
  const source = fileOfEntry(mirror.folder, from);
  const destination = fileOfEntry(mirror.folder, to);
  try {
    await moveEntry(source, destination);
  } catch (error) {
    if (!isNameTaken(error)) {
      throw error;
    }
    // The primary had nothing there, so what the mirror has is out of date.
    await removeFromLibrary(mirror, to);
    await moveEntry(source, destination);
  }
}
