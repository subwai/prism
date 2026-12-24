import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import { findMissingFile } from '#library/find-missing-file';
import type { HostLibraryRuntime } from '#library/host-library';
import { type LibraryRoot, updateHostLibraryRoot } from '#repositories/host-identity';
import { errorMessage } from '@prism/shared';

/**
 * Moves a primary's library to another folder, such as on a new disk. The library stays the same
 * one, so devices keep their edits and mirrors keep following. That is only right if the folder
 * holds the same files: mirrors delete what their primary lacks, so with an empty folder, or
 * another library's, they would delete their good copies.
 *
 * So the folder has to be the library's own, moved on its disk, or hold every file the catalog
 * lists. Returns why it can't be used, or `null` once it is saved; the library then has to be
 * opened again.
 *
 * Until then no edit is applied, as it would only reach the folder the library leaves. Edits that
 * arrive are kept, and applied in the new folder.
 */
export async function movePrimaryLibrary(options: {
  db: HostDatabase;
  /** This host, with the folder its library is in now. */
  host: LoadedHostIdentity;
  library: HostLibraryRuntime | null;
  newRoot: LibraryRoot;
}): Promise<string | null> {
  const { db, host, library, newRoot } = options;
  const applier = library?.primary?.notes.applier;
  if (!library || !applier) {
    return 'The library isn’t open on this host yet. Try again soon.';
  }
  if (applier.isPaused) {
    return 'This host is already checking a new folder for the library.';
  }
  const isOwn = isOwnFolder(host, newRoot);
  if (isOwn && host.libraryRootPath === newRoot.libraryRootPath) {
    return null;
  }
  await applier.pause();
  const refusal = isOwn ? null : await findWhyNotWhole(library, newRoot.libraryRootPath);
  if (refusal !== null) {
    applier.resume();
    return refusal;
  }
  updateHostLibraryRoot(db, { ...newRoot, libraryId: library.libraryId });
  return null;
}

/** Whether `newRoot` is the folder the library is in, wherever on its disk that is now. */
function isOwnFolder(host: LoadedHostIdentity, newRoot: LibraryRoot): boolean {
  return (
    host.libraryRootFileId === newRoot.libraryRootFileId &&
    host.libraryVolumeId === newRoot.libraryVolumeId
  );
}

/** Why `folder` doesn't hold the whole library, or `null` if it does. */
async function findWhyNotWhole(
  library: HostLibraryRuntime,
  folder: string,
): Promise<string | null> {
  try {
    const { catalog } = library.library;
    if ((await catalog.call('fullReads')).lastMs === null) {
      return 'This host hasn’t read the whole library yet. Try again once it has.';
    }
    // What was just written into the library may still be on its way into the catalog.
    await catalog.committed();
    const missing = await findMissingFile(folder, (folderId) =>
      library.listEntriesInFolder(folderId),
    );
    return (
      missing &&
      `This host is the library’s primary, so its new folder has to hold the whole library. “${missing}” isn’t there, or is another version. Copy the library there first, and keep the files’ dates.`
    );
  } catch (error) {
    return `Couldn’t check that folder: ${errorMessage(error)}`;
  }
}
