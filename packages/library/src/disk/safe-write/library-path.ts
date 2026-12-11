import path from 'node:path';

// A library path names a file by where it is inside the library, with `/` between names on every
// system, such as `2019/Beach/IMG_0412.jpg`. The apply journal keeps paths this way, so a journal
// written on Windows reads the same on a Mac, and a library moved to another place or drive still
// matches it.

/** `file`, inside the library at `root`, as a library path. Throws for a file outside it. */
export function toLibraryPath(root: string, file: string): string {
  const relative = path.relative(root, file);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${file} is not inside the library at ${root}.`);
  }
  return relative.split(path.sep).join('/');
}

/** The file on this system that the library path `libraryPath` names inside `root`. */
export function fromLibraryPath(root: string, libraryPath: string): string {
  const names = libraryPath.split('/');
  if (names.some((name) => name === '' || name === '.' || name === '..')) {
    throw new Error(`${libraryPath} is not a library path.`);
  }
  return path.join(root, ...names);
}
