import type { HostDatabase } from '#database/open';
import { foldersDownTo } from '#notes/uploads/make-folders';
import type { FilingLibrary } from '#notes/uploads/upload-filer';
import {
  deleteUnfinishedFiling,
  listUnfinishedFilings,
  type UnfinishedFiling,
} from '#repositories/unfinished-filings';
import { listDirectory } from '@prism/fs-native';
import { joinEntryId } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';

// A filing moves an upload into its folder and then writes it into the catalog. If the host stops
// between the two, the file is in the library but not in the catalog, which the duplicate check
// asks, so the same file sent again would be filed a second time. So the filer records each move
// before it starts, by the upload's file ID, which a rename keeps, and before the next filing
// finishes any it finds: it looks for that file ID in the folder, and writes the file into the
// catalog if the move happened. A record whose file isn't there was a move that never happened,
// and the upload is still staged.

/** Writes into the catalog every upload an earlier filing moved in but stopped before writing. */
export async function finishUnfinishedFilings(options: {
  db: HostDatabase;
  library: FilingLibrary;
}): Promise<void> {
  const { db, library } = options;
  for (const filing of listUnfinishedFilings(db)) {
    // oxlint-disable-next-line no-await-in-loop -- nearly always none, and one after another
    const name = await nameOfMovedUpload(library.root, filing);
    if (name !== null) {
      const id = joinEntryId(filing.folderPath, name);
      const missingFolders = foldersDownTo(filing.folderPath).filter(
        (folderId) => library.entryAt(folderId) === null,
      );
      // oxlint-disable-next-line no-await-in-loop
      await library.addToCatalog([...missingFolders, id]);
    }
    deleteUnfinishedFiling(db, filing.fileId);
  }
}

/** The name the upload of `filing` has in its folder, or `null` if it never got there. */
async function nameOfMovedUpload(root: string, filing: UnfinishedFiling): Promise<string | null> {
  try {
    // A folder listing gives every file's ID with no look at each file.
    const entries = await listDirectory(fileOfEntry(root, filing.folderPath));
    return entries.find((entry) => entry.fileId === filing.fileId)?.name ?? null;
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return null;
    }
    throw error;
  }
}
