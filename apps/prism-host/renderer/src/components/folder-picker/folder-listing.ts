import { findFolderNamed } from '#components/folder-picker/matching-folders';
import { hostErrorMessage } from '#host-error-message';
import type { HostAppAPI } from '@prism/host-ipc';
import type { HostDiskEntry } from '@prism/sync';

/** The subfolders of a folder on the host's disks, or why they can't be shown. */
export type FolderListing =
  | {
      kind: 'loaded';
      /** The listed folder as the host writes it, or `null` for the list of drives. */
      folderPath: string | null;
      folders: readonly HostDiskEntry[];
    }
  | { kind: 'failed'; reason: string };

/** Asks the host for a folder's subfolders. It never rejects: a failure is a listing too. */
export function loadFolderListing(api: HostAppAPI, folder: string | null): Promise<FolderListing> {
  return api.browseFolders(folder).then(
    ({ currentPath, entries }): FolderListing => ({
      folderPath: currentPath,
      folders: entries,
      kind: 'loaded',
    }),
    (error: unknown): FolderListing => ({ kind: 'failed', reason: hostErrorMessage(error) }),
  );
}

/**
 * The folder a typed path stands for: the listed one when no name is typed after it, or the one
 * in it with that whole name. `null` if there is none the host can read.
 */
export function findTypedFolder(listing: FolderListing, typedName: string): string | null {
  if (listing.kind === 'failed') {
    return null;
  }
  if (typedName === '') {
    return listing.folderPath;
  }
  const folder = findFolderNamed(listing.folders, typedName);
  return folder?.readable ? folder.path : null;
}
