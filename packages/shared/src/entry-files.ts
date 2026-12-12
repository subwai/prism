import { ID_SEPARATOR, LIBRARY_FOLDER_ID } from '#entry-ids';
import path from 'node:path';

// Between entry IDs, which join names with `/` on every system (see `entry-ids.ts`), and the
// paths of files on this system, which join them with `\` on Windows. Prism turns an ID into a
// path only here, where it touches the disk, and turns a path from the disk into an ID only here.
// On a Mac both join names with `/`, so nothing changes, and a name holding `\` stays one name.

/**
 * The file on this system that the entry `id` names inside the library at `root`. Throws for an
 * ID with a name this system would read as more than one, such as `a\..` on Windows, which could
 * reach outside the library.
 */
export function fileOfEntry(root: string, id: string): string {
  if (id === LIBRARY_FOLDER_ID) {
    return root;
  }
  const names = id.split(ID_SEPARATOR);
  if (path.sep !== ID_SEPARATOR && names.some((name) => name.includes(path.sep))) {
    throw new Error(`“${id}” names a file this system can’t hold.`);
  }
  return path.join(root, ...names);
}

/**
 * The ID of the entry at `relativePath`, a path inside the library as this system writes it, such
 * as `path.relative` or a folder watcher gives one: `.` for the library's own folder.
 */
export function entryIdOfRelativePath(relativePath: string): string {
  if (relativePath === '' || relativePath === LIBRARY_FOLDER_ID) {
    return LIBRARY_FOLDER_ID;
  }
  return path.sep === ID_SEPARATOR ? relativePath : relativePath.split(path.sep).join(ID_SEPARATOR);
}

/** The ID of `file` inside the library at `root`, or `null` if it is not inside it. */
export function entryIdOfFile(root: string, file: string): string | null {
  const relative = path.relative(root, file);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return entryIdOfRelativePath(relative);
}
