import { listenOnChannel } from '#ipc-listeners';
import {
  Listeners,
  PHOTO_CHANNELS,
  type PhotosMainAPI,
  RENDERER_ORIGIN_ARGUMENT,
  WORKER_PORT_HANDOFF,
  type WorkerPortHandoff,
} from '@prism/shared';
import { ipcRenderer } from 'electron';

/** The origin of the app's own pages, the only one the worker's port is handed to. */
const rendererOrigin =
  process.argv
    .find((argument) => argument.startsWith(RENDERER_ORIGIN_ARGUMENT))
    ?.slice(RENDERER_ORIGIN_ARGUMENT.length) ?? '';

// Opening a library brings a port to its worker, with the library session's ID. The page calls
// the worker over it itself, so the worker's answers reach the page without a copy through the
// preload. This is Electron's pattern for giving a port to a page with context isolation: the
// preload passes it on with `window.postMessage`, which only a page of the app's origin hears.
ipcRenderer.on(PHOTO_CHANNELS.worker, (event, session: string) => {
  const handoff: WorkerPortHandoff = { kind: WORKER_PORT_HANDOFF, session };
  window.postMessage(handoff, rendererOrigin, event.ports);
});

const backgroundPauseListeners = new Listeners<boolean>();
/** Whether background work is paused, as main last said; `null` until it has. */
let backgroundPaused: boolean | null = null;

function receiveBackgroundPaused(paused: boolean) {
  backgroundPaused = paused;
  backgroundPauseListeners.tell(paused);
}

// Main sends each change. Its answer to the question is never older than a change heard before
// it, as both come over the one channel in order.
listenOnChannel<boolean>(PHOTO_CHANNELS.backgroundWorkPaused, receiveBackgroundPaused);
ipcRenderer
  .invoke(PHOTO_CHANNELS.isBackgroundWorkPaused)
  .then((paused: boolean) => receiveBackgroundPaused(paused))
  .catch(() => null);

/**
 * What the main process does for the open library: picking folders, remembering what the window
 * showed, menus and original files. Each window has one, so its state lives in this module.
 */
export const photos: PhotosMainAPI = {
  closeFolder: () => ipcRenderer.invoke(PHOTO_CHANNELS.closeFolder),
  currentFolder: () => ipcRenderer.invoke(PHOTO_CHANNELS.currentFolder),
  getOriginalURL: (entryId) => ipcRenderer.invoke(PHOTO_CHANNELS.getOriginalURL, entryId),
  onBackgroundWorkPaused: (listener) => {
    if (backgroundPaused !== null) {
      listener(backgroundPaused);
    }
    return backgroundPauseListeners.add(listener);
  },
  onUpgrading: (listener) => listenOnChannel<boolean>(PHOTO_CHANNELS.upgrading, listener),
  openFolder: () => ipcRenderer.invoke(PHOTO_CHANNELS.openFolder),
  openHostLibrary: (hostId, libraryId) =>
    ipcRenderer.invoke(PHOTO_CHANNELS.openHostLibrary, hostId, libraryId),
  openedFolders: () => ipcRenderer.invoke(PHOTO_CHANNELS.openedFolders),
  pauseBackgroundWork: (paused) => ipcRenderer.invoke(PHOTO_CHANNELS.pauseBackgroundWork, paused),
  rememberCurrentFolder: (session, folderId) =>
    ipcRenderer.invoke(PHOTO_CHANNELS.rememberCurrentFolder, session, folderId),
  rememberOpenedFolders: (session, folders) =>
    ipcRenderer.invoke(PHOTO_CHANNELS.rememberOpenedFolders, session, folders),
  rememberViewPreferences: (preferences) =>
    ipcRenderer.invoke(PHOTO_CHANNELS.rememberViewPreferences, preferences),
  restoreLibrary: () => ipcRenderer.invoke(PHOTO_CHANNELS.restoreLibrary),
  showEntryMenu: (entryId, position) =>
    ipcRenderer.invoke(PHOTO_CHANNELS.showEntryMenu, entryId, position),
  viewPreferences: () => ipcRenderer.invoke(PHOTO_CHANNELS.viewPreferences),
};
