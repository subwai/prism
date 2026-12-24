import { isIgnored } from '@prism/media';
import { idsAbove, LIBRARY_FOLDER_ID, nameOf } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNameTaken } from '@prism/shared/fs-errors';
import { lstat, mkdir } from 'node:fs/promises';

// A device can add photos to a folder it made itself, which the library doesn't have yet. The
// filer makes such folders on the way, and tells the catalog of each one it made.

/** How making the folders for an add went; see each kind. */
export type MadeFolders =
  | {
      kind: 'made';
      /** The entry IDs of the folders that weren't there, from the outermost in. */
      newFolderIds: string[];
    }
  | {
      /**
       * Something other than a folder, such as a file or a link, has the name of one of the
       * folders, or the name is one Prism keeps for itself.
       */
      kind: 'not-a-folder';
      id: string;
    };

/** Makes the folder `folderId` inside the library at `root`, and every folder on the way to it. */
export async function makeFolders(root: string, folderId: string): Promise<MadeFolders> {
  const newFolderIds: string[] = [];
  for (const id of foldersDownTo(folderId)) {
    if (isIgnored(nameOf(id))) {
      return { id, kind: 'not-a-folder' };
    }
    // oxlint-disable-next-line no-await-in-loop -- each folder goes inside the one before
    const made = await makeOneFolder(fileOfEntry(root, id));
    if (made === 'file-there') {
      return { id, kind: 'not-a-folder' };
    }
    if (made === 'made') {
      newFolderIds.push(id);
    }
  }
  return { kind: 'made', newFolderIds };
}

/** The IDs of the folders from the library's top down to `folderId`, not the library's own. */
export function foldersDownTo(folderId: string): string[] {
  if (folderId === LIBRARY_FOLDER_ID) {
    return [];
  }
  return [...idsAbove(folderId).toReversed().slice(1), folderId];
}

/** Makes `folder` if nothing is there, and says whether it did, found one, or found a file. */
async function makeOneFolder(folder: string): Promise<'made' | 'was-there' | 'file-there'> {
  try {
    await mkdir(folder);
    return 'made';
  } catch (error) {
    if (!isNameTaken(error)) {
      throw error;
    }
  }
  // Not following a link, which could lead out of the library.
  return (await lstat(folder)).isDirectory() ? 'was-there' : 'file-there';
}
