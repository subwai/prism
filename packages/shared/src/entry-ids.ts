// An entry ID names a file or folder by where it is inside the library: its folders' names and
// its own, joined by `/` on every system, such as `2019/Beach/IMG_0412.jpg`. The library's own
// folder is `.`. A catalog written on Windows reads the same on a Mac, and notes, which name files
// the same way, match IDs as they are.
//
// These are plain string steps rather than Node's `path.posix`, so the window can use them too.
// An ID is always in normal form (no `.`, `..` or empty names), so splitting at `/` is all
// `path.posix` would do. Only where Prism touches the disk does an ID become a path of the
// system's own, through `@prism/shared/entry-files`.

/** What joins the names in an entry ID, on every system. */
export const ID_SEPARATOR = '/';

/** The ID of the library's own folder. */
export const LIBRARY_FOLDER_ID = '.';

/** The ID of the entry named `name` in the folder at `parentId`. */
export function joinEntryId(parentId: string, name: string): string {
  return parentId === LIBRARY_FOLDER_ID ? name : `${parentId}${ID_SEPARATOR}${name}`;
}

/** The ID of the folder the entry at `id` is in: `.` for one at the top of the library. */
export function parentIdOf(id: string): string {
  const end = id.lastIndexOf(ID_SEPARATOR);
  return end === -1 ? LIBRARY_FOLDER_ID : id.slice(0, end);
}

/** The name of the entry at `id`, the last of its ID's names. */
export function nameOf(id: string): string {
  return id.slice(id.lastIndexOf(ID_SEPARATOR) + 1);
}

/** The folder the entry at `id` is in, and its name. */
export function placeOf(id: string): { parentId: string; name: string } {
  return { name: nameOf(id), parentId: parentIdOf(id) };
}

/**
 * Whether `id` names a place inside the library, as every entry's ID does: `.` for the library's
 * folder, or names joined by `/`, none of them empty, `.` or `..`. Reading a folder joins its ID
 * to the library's path, so an ID such as `../other` would read a folder outside it.
 */
export function isInsideLibrary(id: string): boolean {
  return (
    id === LIBRARY_FOLDER_ID ||
    id.split(ID_SEPARATOR).every((name) => name !== '' && name !== '.' && name !== '..')
  );
}

/** Whether the entry at `id` is inside the folder at `folderId`, however deep, but not it. */
export function isInsideFolder(id: string, folderId: string): boolean {
  return folderId === LIBRARY_FOLDER_ID
    ? id !== LIBRARY_FOLDER_ID
    : id.startsWith(`${folderId}${ID_SEPARATOR}`);
}

/** How deep `id` is inside the library, whose own folder is `.`. */
export function depthOf(id: string): number {
  return id === LIBRARY_FOLDER_ID ? 0 : id.split(ID_SEPARATOR).length;
}

/** `id` as it is once the entry `from`, or a folder holding it, is moved to `to`. */
export function movedId(id: string, from: string, to: string): string {
  if (id === from) {
    return to;
  }
  return isInsideFolder(id, from) ? to + id.slice(from.length) : id;
}

/** The IDs among `ids` that are `folderId` itself or inside it. */
export function idsWithin(folderId: string, ids: Iterable<string>): string[] {
  return [...ids].filter((id) => id === folderId || isInsideFolder(id, folderId));
}

/** Whether `id` is inside one of `folders`, other than the library's own folder. */
export function isInsideAny(folders: Set<string>, id: string): boolean {
  for (let parent = parentIdOf(id); parent !== LIBRARY_FOLDER_ID; parent = parentIdOf(parent)) {
    if (folders.has(parent)) {
      return true;
    }
  }
  return false;
}

/**
 * The IDs of the folders the entry at `id` is inside, nearest first, up to the library's own
 * folder, `.`.
 */
export function idsAbove(id: string): string[] {
  const above: string[] = [];
  for (let current = id; current !== LIBRARY_FOLDER_ID;) {
    current = parentIdOf(current);
    above.push(current);
  }
  return above;
}
