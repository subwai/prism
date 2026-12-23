import type { HostDatabase } from '#database/open';
import { isInState, isThere } from '#mirror/file-state';
import { removeFromLibrary } from '#mirror/kept-files';
import type { Mirror } from '#mirror/mirror';
import { moveEntry } from '#mirror/move-entry';
import { patchFile } from '#mirror/patch-file';
import {
  deleteMissingFiles,
  hasMissingFiles,
  moveMissingFiles,
  saveMissingFile,
} from '#repositories/missing-files';
import { isNameTaken } from '@prism/library';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { FileState, OperationChange, OperationTarget, SyncTransportClient } from '@prism/sync';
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

async function needFile(
  mirror: Mirror,
  { file, path }: { file: FileState; path: string },
): Promise<MissingFilesUpdate> {
  const isCopied = await isInState(fileOfEntry(mirror.folder, path), file);
  return isCopied ? { kind: 'remove', path } : { file, kind: 'add', path };
}

/** Moves a file or folder, some or all of which may still be missing. */
async function moveInLibrary(
  mirror: Mirror,
  { from, target, to }: { from: string; target: OperationTarget; to: string },
): Promise<MissingFilesUpdate | UnknownFolder> {
  const source = fileOfEntry(mirror.folder, from);
  const destination = fileOfEntry(mirror.folder, to);
  if (await isThere(source)) {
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
    return { from, kind: 'move', to };
  }
  if (hasMissingFiles(mirror.db, from)) {
    return { from, kind: 'move', to };
  }
  switch (target.kind) {
    case 'file': {
      return needFile(mirror, { file: target.file, path: to });
    }
    case 'folder': {
      if (target.fileCount === 0) {
        await mkdir(destination, { recursive: true });
        return { kind: 'none' };
      }
      // It is there already if the move was made before but not recorded.
      return (await isThere(destination)) ? { from, kind: 'move', to } : { kind: 'unknown-folder' };
    }
    // No default
  }
}
