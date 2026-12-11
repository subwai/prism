import { LibrarySession } from '#data/session/library-session';
import { replace } from 'react-router';

let library: LibrarySession | null = null;
let restoring: Promise<unknown> | null = null;

// The tree remembers what it opened and closed a moment after, which closing the window or
// quitting would otherwise lose.
addEventListener('pagehide', () => library?.tree.saveOpenedFoldersNow());

export function requireLibrary() {
  if (!library) {
    throw replace('/');
  }
  return library;
}

/** Reopens the previous session's folder once per page load, so reloads keep their place. */
export async function restoreLibrary() {
  restoring ??= globalThis.app.photos
    .restoreFolder()
    .then((root) => {
      if (root && !library) {
        library = new LibrarySession(root, globalThis.app.photos, globalThis.app.trash);
      }
    })
    .catch(() => null);
  await restoring;
  return library !== null;
}

export async function loadLibrary() {
  await restoreLibrary();
  return requireLibrary();
}

export async function openLibrary() {
  const root = await globalThis.app.photos.openFolder();
  if (!root) {
    return false;
  }
  library?.close();
  library = new LibrarySession(root, globalThis.app.photos, globalThis.app.trash);
  return true;
}

/** Opens a library served by a paired Prism Host, replacing any currently open session. */
export async function openHostLibrary(hostId: string, libraryId: string) {
  const root = await globalThis.app.photos.openHostLibrary(hostId, libraryId);
  library?.close();
  library = new LibrarySession(root, globalThis.app.photos, globalThis.app.trash);
  return true;
}
