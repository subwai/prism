import { ID_SEPARATOR, LIBRARY_FOLDER_ID } from '@prism/shared';
import path from 'node:path';

// The copies of pinned originals live in one folder beside the library's catalog, laid out as the
// library is: the copy of `Trips/Beach/IMG_1.jpg` is at `<copies>/Trips/Beach/IMG_1.jpg`. The
// folder holds only copies Prism downloaded or kept, so a pass deletes from it freely, and never
// from anywhere else.

/** Where a host library's pinned originals are kept on this Mac. */
export function copiesFolderBeside(catalogFile: string): string {
  const { dir, name } = path.parse(catalogFile);
  return path.join(dir, `${name}.pinned`);
}

/**
 * Where the copy of the entry or folder `id` goes in `copiesFolder`. Throws for an ID with a part
 * that would lead out of it, which a catalog never holds.
 */
export function copyPathOf(copiesFolder: string, id: string): string {
  if (id === LIBRARY_FOLDER_ID) {
    return copiesFolder;
  }
  const parts = id.split(ID_SEPARATOR);
  if (
    parts.some((part) => part === '' || part === '.' || part === '..' || part.includes(path.sep))
  ) {
    throw new Error(`“${id}” isn’t a path inside the library.`);
  }
  return path.join(copiesFolder, ...parts);
}

/**
 * How far apart two modified times may be and still be the same file's: a catalog keeps them as
 * floating-point milliseconds, which a file system may round. The host allows the same.
 */
const MODIFIED_MS_TOLERANCE = 2;

/** Whether a copy with `copy`'s size and time is the file the catalog lists. */
export function isSameFile(
  copy: { size: number; mtimeMs: number },
  listed: { size: number; modifiedMs: number },
): boolean {
  return (
    copy.size === listed.size && Math.abs(copy.mtimeMs - listed.modifiedMs) <= MODIFIED_MS_TOLERANCE
  );
}
