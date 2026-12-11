import { isInsideLibrary, LIBRARY_FOLDER_ID } from '@prism/shared';
import { entryIdOfFile, fileOfEntry } from '@prism/shared/entry-files';

// The apply journal names each file by its entry ID, such as `2019/Beach/IMG_0412.jpg`, which
// joins names with `/` on every system, so a journal written on Windows reads the same on a Mac,
// and a library moved to another place or drive still matches it. These are stricter than the
// shared steps they use: a journal record always names a file, never the library's own folder,
// and one that names a place outside the library is refused rather than followed.

/** `file`, inside the library at `root`, as a library path. Throws for a file outside it. */
export function toLibraryPath(root: string, file: string): string {
  const id = entryIdOfFile(root, file);
  if (id === null || id === LIBRARY_FOLDER_ID) {
    throw new Error(`${file} is not inside the library at ${root}.`);
  }
  return id;
}

/** The file on this system that the library path `libraryPath` names inside `root`. */
export function fromLibraryPath(root: string, libraryPath: string): string {
  if (libraryPath === LIBRARY_FOLDER_ID || !isInsideLibrary(libraryPath)) {
    throw new Error(`${libraryPath} is not a library path.`);
  }
  return fileOfEntry(root, libraryPath);
}
