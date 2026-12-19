import { closeHosts, getHostLaunchInfo, hostsWritten, rememberHostRole } from '#hosts';
import { addPhotosFromDialog } from '#photos/main/add-photos';
import { popUpEntryMenu } from '#photos/main/entry-menu';
import { originalURL, registerMediaProtocol } from '#photos/main/media-protocol/media-protocol';
import { currentFolder, rememberCurrentFolder } from '#photos/main/remembered/current-folder';
import { lastFolder, rememberFolder } from '#photos/main/remembered/last-folder';
import { openedFolders, rememberOpenedFolders } from '#photos/main/remembered/opened-folders';
import { rememberedFilesWritten } from '#photos/main/remembered/remembered-file';
import { rememberViewPreferences, viewPreferences } from '#photos/main/remembered/view-preferences';
import {
  closeAllSessions,
  closeSession,
  isBackgroundWorkPaused,
  onBackgroundWorkPaused,
  openHostLibrary,
  openSession,
  pauseBackgroundWork,
  saveLibrariesBeforeQuitting,
  sessionOf,
  sessionStorageKey,
} from '#photos/main/sessions';
import { waitBeforeQuitting } from '#photos/main/wait-before-quitting';
import {
  isViewPreferences,
  requireBoolean,
  requireOpenedFolders,
  requireString,
} from '#photos/validate';
import { isRendererURL } from '#renderer-url';
import { type MenuPosition, PHOTO_CHANNELS, type PhotoRoot } from '@prism/shared';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { realpath } from 'node:fs/promises';

const NO_FOLDER = 'Select a folder first.';

/** Tells the window whether the catalog is being upgraded, which can take a minute. */
function sendUpgrading(window: WebContents, upgrading: boolean) {
  if (!window.isDestroyed()) {
    window.send(PHOTO_CHANNELS.upgrading, upgrading);
  }
}

/**
 * Opens `root` for the window asking, and gives it a port to call the library worker on, with
 * the session's ID; the port arrives before the folder does.
 */
async function open(event: IpcMainInvokeEvent, owner: number, root: string) {
  const { client, id } = openSession(owner, root, () => sendUpgrading(event.sender, true));
  const folder = await client.folder.finally(() => sendUpgrading(event.sender, false));
  event.sender.postMessage(PHOTO_CHANNELS.worker, id, [await client.connect()]);
  return { ...folder, session: id } satisfies PhotoRoot;
}

/**
 * Opens a library served by a paired Prism Host for the window asking, handing it a direct
 * `MessagePort` speaking `PhotoBackend` just like `open`.
 */
async function openHost(
  event: IpcMainInvokeEvent,
  owner: number,
  hostId: string,
  libraryId: string,
): Promise<PhotoRoot> {
  const { host, identityFile, prismVersion } = await getHostLaunchInfo(hostId);
  const { client, session } = openHostLibrary(owner, {
    host,
    hostRoleSeen: (hostRole) => {
      rememberHostRole(hostId, hostRole).catch(() => null);
    },
    identityFile,
    libraryId,
    prismVersion,
    upgrading: () => sendUpgrading(event.sender, true),
  });
  const folder = await client.folder.finally(() => sendUpgrading(event.sender, false));
  event.sender.postMessage(PHOTO_CHANNELS.worker, session.id, [await client.connect()]);
  return { ...folder, session: session.id } satisfies PhotoRoot;
}

export function registerPhotosAPI(): void {
  const choosing = new Map<number, symbol>();
  const tracked = new Set<number>();

  function close(owner: number): void {
    choosing.delete(owner);
    closeSession(owner);
  }

  /** The window asking, which must be the application's own page; its folder closes with it. */
  function ownerOf(event: IpcMainInvokeEvent): number {
    const frame = event.senderFrame;
    const owner = event.sender.id;
    if (!frame || frame !== event.sender.mainFrame || !isRendererURL(frame.url)) {
      throw new Error('Photo API is only available to the application window.');
    }
    if (!tracked.has(owner)) {
      tracked.add(owner);
      event.sender.on('did-start-navigation', (_navigationEvent, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) {
          close(owner);
        }
      });
      event.sender.once('destroyed', () => {
        close(owner);
        tracked.delete(owner);
      });
    }
    return owner;
  }

  ipcMain.handle(PHOTO_CHANNELS.openFolder, async (event) => {
    const owner = ownerOf(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    const token = Symbol('folder dialog');
    if (!window || choosing.has(owner)) {
      return null;
    }
    choosing.set(owner, token);
    try {
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      const [picked] = result.filePaths;
      if (result.canceled || !picked) {
        return null;
      }
      // The folder's catalog and what is kept for it go by its canonical path, found while the
      // folder is at hand, as it was just picked, so a launch opens it without the disk.
      const root = await realpath(picked);
      if (event.sender.isDestroyed() || choosing.get(owner) !== token) {
        return null;
      }
      const folder = await open(event, owner, root);
      await rememberFolder(root);
      return folder;
    } finally {
      if (choosing.get(owner) === token) {
        choosing.delete(owner);
      }
    }
  });
  ipcMain.handle(PHOTO_CHANNELS.addPhotos, (event, folderId: unknown) => {
    const owner = ownerOf(event);
    requireString(folderId);
    return addPhotosFromDialog(event, { folderId, owner });
  });
  ipcMain.handle(
    PHOTO_CHANNELS.openHostLibrary,
    async (event, hostId: unknown, libraryId: unknown) => {
      const owner = ownerOf(event);
      requireString(hostId);
      requireString(libraryId);
      if (event.sender.isDestroyed()) {
        throw new Error('Application window closed while opening host library.');
      }
      return await openHost(event, owner, hostId, libraryId);
    },
  );
  // Only reopens a folder the user picked through the dialog in an earlier session, whether or
  // not it is there now: the window shows it from its catalog, and says so if it is gone.
  ipcMain.handle(PHOTO_CHANNELS.restoreFolder, async (event) => {
    const owner = ownerOf(event);
    const root = await lastFolder();
    if (!root || sessionOf(owner) || choosing.has(owner) || event.sender.isDestroyed()) {
      return null;
    }
    return open(event, owner, root).catch(() => null);
  });
  ipcMain.handle(PHOTO_CHANNELS.closeFolder, (event) => close(ownerOf(event)));
  ipcMain.handle(PHOTO_CHANNELS.openedFolders, (event) => {
    const session = sessionOf(ownerOf(event));
    if (!session) {
      throw new Error(NO_FOLDER);
    }
    return openedFolders(sessionStorageKey(session));
  });
  ipcMain.handle(
    PHOTO_CHANNELS.rememberOpenedFolders,
    async (event, sessionId: unknown, folders: unknown) => {
      const session = sessionOf(ownerOf(event));
      requireString(sessionId);
      requireOpenedFolders(folders);
      // The window may have opened another folder since, which these are not of.
      if (session?.id === sessionId) {
        await rememberOpenedFolders(sessionStorageKey(session), folders);
      }
    },
  );
  ipcMain.handle(PHOTO_CHANNELS.currentFolder, (event) => {
    const session = sessionOf(ownerOf(event));
    if (!session) {
      throw new Error(NO_FOLDER);
    }
    return currentFolder(sessionStorageKey(session));
  });
  ipcMain.handle(
    PHOTO_CHANNELS.rememberCurrentFolder,
    async (event, sessionId: unknown, folderId: unknown) => {
      const session = sessionOf(ownerOf(event));
      requireString(sessionId);
      requireString(folderId);
      // The window may have opened another folder since, which this is not inside.
      if (session?.id === sessionId) {
        await rememberCurrentFolder(sessionStorageKey(session), folderId);
      }
    },
  );
  ipcMain.handle(PHOTO_CHANNELS.viewPreferences, (event) => {
    ownerOf(event);
    return viewPreferences();
  });
  ipcMain.handle(PHOTO_CHANNELS.rememberViewPreferences, async (event, preferences: unknown) => {
    ownerOf(event);
    if (!isViewPreferences(preferences)) {
      throw new Error('Invalid view preferences.');
    }
    await rememberViewPreferences(preferences);
  });
  ipcMain.handle(
    PHOTO_CHANNELS.showEntryMenu,
    (event, entryId: string, position?: MenuPosition) => {
      const session = sessionOf(ownerOf(event));
      if (!session) {
        throw new Error(NO_FOLDER);
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || typeof entryId !== 'string') {
        return null;
      }
      // The open folder itself, whose ID is '.', is renamed by opening its parent instead.
      const isLibraryFolder = entryId === '.';
      switch (session.kind) {
        case 'folder': {
          const locate = () => session.client.call('resolve', entryId);
          const entry = { kind: 'on-disk', locate, renamable: !isLibraryFolder } as const;
          return popUpEntryMenu(window, { entry, position });
        }
        case 'host': {
          const renamable = session.isEditable && !isLibraryFolder;
          return popUpEntryMenu(window, { entry: { kind: 'on-host', renamable }, position });
        }
        // No default
      }
    },
  );
  ipcMain.handle(PHOTO_CHANNELS.pauseBackgroundWork, (event, paused: unknown) => {
    ownerOf(event);
    requireBoolean(paused);
    pauseBackgroundWork(paused);
  });
  ipcMain.handle(PHOTO_CHANNELS.isBackgroundWorkPaused, (event) => {
    ownerOf(event);
    return isBackgroundWorkPaused();
  });
  // Main holds the one switch, so every window shows it as it changes, not as each library's
  // worker next reports.
  onBackgroundWorkPaused((paused) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(PHOTO_CHANNELS.backgroundWorkPaused, paused);
    }
  });
  ipcMain.handle(PHOTO_CHANNELS.getOriginalURL, async (event, entryId: string) => {
    const session = sessionOf(ownerOf(event));
    if (!session) {
      throw new Error(NO_FOLDER);
    }
    switch (session.kind) {
      case 'folder': {
        await session.client.call('original', entryId);
        return originalURL(session.id, entryId);
      }
      case 'host': {
        return originalURL(session.id, entryId);
      }
      // No default
    }
  });

  registerMediaProtocol();
  // Each worker saves its Trash runs' records and its tree's listing before it is stopped, in the
  // same wait as remembered files and saved host state.
  waitBeforeQuitting(app, {
    pending: () =>
      Promise.all([rememberedFilesWritten(), saveLibrariesBeforeQuitting(), hostsWritten()]),
    stop: () => {
      closeAllSessions();
      closeHosts();
    },
  });
}
