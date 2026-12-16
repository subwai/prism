import { runHandOver } from '#hosts/hand-over/run-hand-over';
import { startHandOverThread } from '#hosts/hand-over/thread-api';
import { broadcastToWindows, requireRendererSender } from '#hosts/ipc';
import type { HostManager } from '#hosts/manager';
import { parseHostId } from '#hosts/validate';
import { photoIndexFile } from '#photos/main/catalog-files';
import { thumbnailDirectory } from '#photos/main/thumbnail-directory';
import { HAND_OVER_CHANNELS, type HandOverActivity, type HandOverStart } from '@prism/shared';
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';

// One hand-over runs at a time: it is a one-time move of a whole library, and two would only
// share the same link to the host.

let activity: HandOverActivity | null = null;
let isRunning = false;

function report(next: HandOverActivity): void {
  activity = next;
  broadcastToWindows(HAND_OVER_CHANNELS.activityChanged, next);
}

/** The same for one share folder and host, so starting it again carries on where it stopped. */
function handOverIdOf(hostId: string, root: string): string {
  return createHash('sha256')
    .update(JSON.stringify([hostId, root]))
    .digest('hex');
}

/** Asks which share folder holds the host's library, by its canonical path; `null` if none. */
async function pickShareFolder(event: IpcMainInvokeEvent): Promise<string | null> {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) {
    return null;
  }
  const picked = await dialog.showOpenDialog(window, {
    buttonLabel: 'Hand Over',
    message: 'Choose the folder on the share that holds this host’s library.',
    properties: ['openDirectory'],
    title: 'Hand Over Catalog',
  });
  const [folder] = picked.filePaths;
  return picked.canceled || folder === undefined ? null : realpath(folder);
}

/**
 * Hands this Mac's catalog of the share folder the person picks to `hostId`, in the background.
 * The catalog is read on a thread of its own, never on main's event loop.
 */
async function startHandOver(
  manager: HostManager,
  event: IpcMainInvokeEvent,
  hostId: string,
): Promise<HandOverStart> {
  const root = await pickShareFolder(event);
  if (root === null) {
    return { kind: 'cancelled' };
  }
  if (isRunning) {
    return { kind: 'started' };
  }
  const thread = startHandOverThread({
    catalogFile: photoIndexFile(),
    root,
    thumbnailDirectory: thumbnailDirectory(),
  });
  if (!(await thread.calls.call('hasLibrary'))) {
    await thread.close();
    return { folder: root, kind: 'no-catalog' };
  }
  const host = await manager.store.getSavedHost(hostId);
  isRunning = true;
  // It runs on in the background; its activity says how it went.
  runHandOver({
    catalog: thread.calls,
    handOverId: handOverIdOf(hostId, root),
    hostName: host?.displayName ?? 'the host',
    report,
    withHost: (send) => manager.pool.withClient(hostId, send),
  })
    .finally(() => {
      isRunning = false;
      return thread.close();
    })
    .catch(() => null);
  return { kind: 'started' };
}

/** Registers the hand-over's IPC handlers, which hand a share's catalog to a host. */
export function registerHandOverAPI(manager: HostManager): void {
  ipcMain.handle(HAND_OVER_CHANNELS.start, (event, hostId: unknown) => {
    requireRendererSender(event);
    return startHandOver(manager, event, parseHostId(hostId));
  });
  ipcMain.handle(HAND_OVER_CHANNELS.activity, (event) => {
    requireRendererSender(event);
    return activity;
  });
}
