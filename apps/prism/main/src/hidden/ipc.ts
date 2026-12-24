import { HiddenFoldersManager } from '#hidden/manager';
import { createHiddenStore } from '#hidden/store';
import { defaultSystemAuthenticator } from '#hidden/system-auth';
import { clearKnownThumbnails } from '#photos/main/media-protocol/media-protocol';
import { sessionOf, sessionStorageKey, syncHiddenFoldersToSessions } from '#photos/main/sessions';
import { requireBoolean, requireEntryId, requireString } from '#photos/validate';
import { isRendererURL } from '#renderer-url';
import {
  HIDDEN_CHANNELS,
  type HiddenUnlockMethod,
  type UpdateHiddenSettingsInput,
} from '@prism/shared';
import {
  app,
  BrowserWindow,
  session as electronSession,
  ipcMain,
  type IpcMainInvokeEvent,
} from 'electron';

const NO_LIBRARY = 'Open a library first.';

/** Singleton hidden-folders manager for the desktop app's main process. */
export const hiddenFolders = new HiddenFoldersManager({
  auth: defaultSystemAuthenticator(),
  store: createHiddenStore(() => app.getPath('userData')),
});

function ownerOf(event: IpcMainInvokeEvent): number {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || !isRendererURL(frame.url)) {
    throw new Error('Hidden folders API is only available to the application window.');
  }
  return event.sender.id;
}

function storageKeyForOwner(owner: number): string | null {
  const open = sessionOf(owner);
  return open ? sessionStorageKey(open) : null;
}

function parseSettingsInput(value: unknown): UpdateHiddenSettingsInput {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid hidden folders settings.');
  }
  const input = value as Record<string, unknown>;
  if (input.method !== 'system' && input.method !== 'code') {
    throw new Error('Invalid unlock method.');
  }
  const parsed: UpdateHiddenSettingsInput = { method: input.method as HiddenUnlockMethod };
  if (input.newCode !== undefined) {
    requireString(input.newCode);
    parsed.newCode = input.newCode;
  }
  if (input.currentCode !== undefined) {
    requireString(input.currentCode);
    parsed.currentCode = input.currentCode;
  }
  return parsed;
}

async function broadcastStatus(): Promise<void> {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue;
    }
    const key = storageKeyForOwner(window.webContents.id);
    const status = await hiddenFolders.getStatus(key);
    if (!window.isDestroyed()) {
      window.webContents.send(HIDDEN_CHANNELS.statusChanged, status);
    }
  }
}

/** Registers IPC handlers for hidden folders and wires lock-state broadcasts to workers & windows. */
export function registerHiddenAPI(): void {
  hiddenFolders.onChange((event) => {
    if (event.kind === 'lockChanged' && !event.unlocked) {
      // Clear cached thumbnail lookups and Electron's HTTP cache so locked images never linger.
      clearKnownThumbnails();
      electronSession.defaultSession.clearCache().catch(() => null);
    }
    let sync: Promise<void> = Promise.resolve();
    if (event.kind === 'foldersChanged') {
      sync = syncHiddenFoldersToSessions(event.storageKey);
    } else if (event.kind === 'lockChanged') {
      sync = syncHiddenFoldersToSessions();
    }
    sync.then(() => broadcastStatus()).catch(() => broadcastStatus());
  });

  ipcMain.handle(HIDDEN_CHANNELS.status, (event) => {
    const owner = ownerOf(event);
    return hiddenFolders.getStatus(storageKeyForOwner(owner));
  });

  ipcMain.handle(HIDDEN_CHANNELS.unlock, async (event, code: unknown) => {
    ownerOf(event);
    if (code !== undefined) {
      requireString(code);
    }
    const result = await hiddenFolders.unlock(code);
    if (result.kind === 'unlocked') {
      await syncHiddenFoldersToSessions();
    }
    return result;
  });

  ipcMain.handle(HIDDEN_CHANNELS.lock, async (event) => {
    ownerOf(event);
    await hiddenFolders.lock();
    await syncHiddenFoldersToSessions();
  });

  ipcMain.handle(
    HIDDEN_CHANNELS.setFolderHidden,
    async (event, folderId: unknown, hidden: unknown) => {
      const owner = ownerOf(event);
      requireEntryId(folderId);
      requireBoolean(hidden);
      const key = storageKeyForOwner(owner);
      if (!key) {
        return { error: NO_LIBRARY, kind: 'failed' };
      }
      const result = await hiddenFolders.setFolderHidden(key, folderId, hidden);
      if (result.kind === 'updated') {
        await syncHiddenFoldersToSessions(key);
      }
      return result;
    },
  );

  ipcMain.handle(HIDDEN_CHANNELS.updateSettings, (event, rawInput: unknown) => {
    const owner = ownerOf(event);
    return hiddenFolders.updateSettings(storageKeyForOwner(owner), parseSettingsInput(rawInput));
  });
}

/** Notifies a window's renderer that the user opened a library so its hidden status stays fresh. */
export async function sendHiddenStatusToWindow(owner: number): Promise<void> {
  const window = BrowserWindow.getAllWindows().find((win) => win.webContents.id === owner);
  if (!window || window.isDestroyed()) {
    return;
  }
  const status = await hiddenFolders.getStatus(storageKeyForOwner(owner));
  if (!window.isDestroyed()) {
    window.webContents.send(HIDDEN_CHANNELS.statusChanged, status);
  }
}
