import type { EntryWithSidecar } from '@prism/catalog';
import { type DirectoryEntry, listDirectory } from '@prism/fs-native';
import { joinEntryId, LIBRARY_FOLDER_ID, nameOf } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { isSameFileVersion } from '@prism/sync';

/** What the check needs to know of a file or folder the catalog lists. */
export type ListedEntry = Pick<EntryWithSidecar, 'id' | 'kind' | 'modifiedMs' | 'sidecar' | 'size'>;

/**
 * Looks in `folder`, which should hold a copy of the library, for every file the catalog lists, and
 * for photos' sidecars.
 * Returns the ID of the first that isn't there, or is there with another size or modified time, or
 * `null` if the copy is whole.
 *
 * It lists each folder once and opens no file, so 2 million files cost about 40,000 listings.
 */
export async function findMissingFile(
  folder: string,
  listEntriesIn: (folderId: string) => ListedEntry[],
): Promise<string | null> {
  const foldersToCheck = [LIBRARY_FOLDER_ID];
  for (let next = foldersToCheck.pop(); next !== undefined; next = foldersToCheck.pop()) {
    // oxlint-disable-next-line no-await-in-loop -- one folder at a time is easy on the disk
    const found = await listByName(fileOfEntry(folder, next));
    for (const entry of listEntriesIn(next)) {
      if (entry.kind === 'directory') {
        foldersToCheck.push(entry.id);
      } else if (!isListedFile(found.get(nameOf(entry.id)), entry)) {
        return entry.id;
      }
      const { sidecar } = entry;
      if (sidecar && !isListedFile(found.get(sidecar.name), sidecar)) {
        return joinEntryId(next, sidecar.name);
      }
    }
  }
  return null;
}

/** What is in `folder`, by name; nothing if it isn't there. */
async function listByName(folder: string): Promise<Map<string, DirectoryEntry>> {
  try {
    return new Map((await listDirectory(folder)).map((entry) => [entry.name, entry]));
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return new Map();
    }
    throw error;
  }
}

function isListedFile(
  found: DirectoryEntry | undefined,
  listed: Pick<ListedEntry, 'modifiedMs' | 'size'>,
): boolean {
  if (!found || found.kind === 'directory') {
    return false;
  }
  if (listed.modifiedMs === null || listed.size === null) {
    // The library's own disk couldn't say either, so being there is all there is to check.
    return true;
  }
  return isSameFileVersion(
    { modifiedTimeMs: found.mtimeMs, sizeBytes: found.size },
    { modifiedTimeMs: listed.modifiedMs, sizeBytes: listed.size },
  );
}
