import { hiddenFolders } from '#hidden/ipc';
import { closeHosts, hostsWritten } from '#hosts';
import { addPhotosFromDialog } from '#photos/main/add-photos';
import { type MenuEntry, popUpEntryMenu } from '#photos/main/entry-menu';
import { originalURL, registerMediaProtocol } from '#photos/main/media-protocol/media-protocol';
import { openLibrary } from '#photos/main/open-library';
import { currentFolder, rememberCurrentFolder } from '#photos/main/remembered/current-folder';
import { lastLibrary, rememberLibrary } from '#photos/main/remembered/last-library';
import { openedFolders, rememberOpenedFolders } from '#photos/main/remembered/opened-folders';
import { rememberedFilesWritten } from '#photos/main/remembered/remembered-file';
import { rememberViewPreferences, viewPreferences } from '#photos/main/remembered/view-preferences';
import {
  closeAllSessions,
  closeSession,
  isBackgroundWorkPaused,
  onBackgroundWorkPaused,
  pauseBackgroundWork,
  saveLibrariesBeforeQuitting,
  sessionOf,
  sessionStorageKey,
} from '#photos/main/sessions';
import { waitBeforeQuitting } from '#photos/main/wait-before-quitting';
import {
  isViewPreferences,
  requireBoolean,
  requireEntryId,
  requireEntryMenuOptions,
  requireOpenedFolders,
  requireString,
} from '#photos/validate';
import { isRendererURL } from '#renderer-url';
import { LIBRARY_FOLDER_ID, PHOTO_CHANNELS } from '@prism/shared';
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { realpath } from 'node:fs/promises';

const NO_FOLDER = 'Select a folder first.';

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
      const library = { kind: 'folder', root } as const;
      const folder = await openLibrary(event, owner, library);
      await rememberLibrary(library);
      return folder;
    } finally {
      if (choosing.get(owner) === token) {
        choosing.delete(owner);
      }
    }
  });
  ipcMain.handle(PHOTO_CHANNELS.addPhotos, (event, folderId: unknown) => {
    const owner = ownerOf(event);
    requireEntryId(folderId);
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
      const library = { hostId, kind: 'host', libraryId } as const;
      const root = await openLibrary(event, owner, library);
      await rememberLibrary(library);
      return root;
    },
  );
  // Only reopens a library the user opened before, a folder picked through the dialog or a paired
  // host's library, whether or not it can be reached now: the window shows it from its catalog.
  // One that can't open, such as a host's that is no longer paired, leaves the start screen.
  ipcMain.handle(PHOTO_CHANNELS.restoreLibrary, async (event) => {
    const owner = ownerOf(event);
    const library = await lastLibrary();
    if (!library || sessionOf(owner) || choosing.has(owner) || event.sender.isDestroyed()) {
      return null;
    }
    return openLibrary(event, owner, library).catch(() => null);
  });
  ipcMain.handle(PHOTO_CHANNELS.closeFolder, (event) => close(ownerOf(event)));
  ipcMain.handle(PHOTO_CHANNELS.openedFolders, async (event) => {
    const session = sessionOf(ownerOf(event));
    if (!session) {
      throw new Error(NO_FOLDER);
    }
    await hiddenFolders.ensureLoaded();
    const key = sessionStorageKey(session);
    const saved = await openedFolders(key);
    return saved.filter(([folderId]) => !hiddenFolders.isEntryHidden(key, folderId));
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
  ipcMain.handle(PHOTO_CHANNELS.currentFolder, async (event) => {
    const session = sessionOf(ownerOf(event));
    if (!session) {
      throw new Error(NO_FOLDER);
    }
    await hiddenFolders.ensureLoaded();
    const key = sessionStorageKey(session);
    const folder = await currentFolder(key);
    return folder && hiddenFolders.isEntryHidden(key, folder) ? null : folder;
  });
  ipcMain.handle(
    PHOTO_CHANNELS.rememberCurrentFolder,
    async (event, sessionId: unknown, folderId: unknown) => {
      const session = sessionOf(ownerOf(event));
      requireString(sessionId);
      requireEntryId(folderId);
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
    async (event, entryId: unknown, options: unknown) => {
      const session = sessionOf(ownerOf(event));
      requireEntryId(entryId);
      requireEntryMenuOptions(options);
      if (!session) {
        throw new Error(NO_FOLDER);
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) {
        return null;
      }
      await hiddenFolders.ensureLoaded();
      const key = sessionStorageKey(session);
      if (hiddenFolders.isEntryHidden(key, entryId)) {
        return null;
      }
      const { isReadOnly, kind, position } = options;
      const canRename = entryId !== LIBRARY_FOLDER_ID;
      const canHide = kind === 'directory' && entryId !== LIBRARY_FOLDER_ID;
      const isHidden =
        hiddenFolders.isUnlocked() && hiddenFolders.isFolderDirectlyHidden(key, entryId);
      const entry: MenuEntry =
        session.kind === 'folder'
          ? { kind: 'on-disk', locate: () => session.client.call('resolve', entryId) }
          : { kind: 'on-host' };
      return popUpEntryMenu(window, {
        canHide,
        canRename,
        entry,
        isHidden,
        isReadOnly,
        kind,
        position,
      });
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
  ipcMain.handle(PHOTO_CHANNELS.getOriginalURL, async (event, entryId: unknown) => {
    const session = sessionOf(ownerOf(event));
    requireEntryId(entryId);
    if (!session) {
      throw new Error(NO_FOLDER);
    }
    await hiddenFolders.ensureLoaded();
    if (hiddenFolders.isEntryHidden(sessionStorageKey(session), entryId)) {
      throw new Error('Entry not found.');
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
      Promise.all([
        rememberedFilesWritten(),
        hiddenFolders.written(),
        saveLibrariesBeforeQuitting(),
        hostsWritten(),
      ]),
    stop: () => {
      closeAllSessions();
      closeHosts();
    },
  });
}
