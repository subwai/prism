import { startHandOverThread } from '#hosts/hand-over/thread-api';
import { runHandOverToHost } from '#hosts/hand-over/to-host';
import { runHandOverToShare } from '#hosts/hand-over/to-share';
import { broadcastToWindows, requireRendererSender } from '#hosts/ipc';
import type { HostManager } from '#hosts/manager';
import { parseHostId } from '#hosts/validate';
import { hostCatalogFile, photoIndexFile } from '#photos/main/catalog-files';
import { thumbnailDirectory } from '#photos/main/thumbnail-directory';
import {
  HAND_OVER_CHANNELS,
  type HandOverActivity,
  type HandOverDirection,
  type HandOverStart,
} from '@prism/shared';
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';

// One hand-over runs at a time, either way: it is a one-time move of a whole library.

let activity: HandOverActivity | null = null;
let isRunning = false;

function report(next: HandOverActivity): void {
  activity = next;
  broadcastToWindows(HAND_OVER_CHANNELS.activityChanged, next);
}

/**
 * The same for one share folder, host and direction, so starting it again carries on where it
 * stopped.
 */
function handOverIdOf(hostId: string, root: string, direction: HandOverDirection): string {
  const named = direction === 'to-host' ? [hostId, root] : [direction, hostId, root];
  return createHash('sha256').update(JSON.stringify(named)).digest('hex');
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

/** Runs `handOver` in the background, one at a time; its activity says how it went. */
function runInBackground(handOver: () => Promise<unknown>): void {
  isRunning = true;
  handOver()
    .finally(() => {
      isRunning = false;
    })
    .catch(() => null);
}

/**
 * Hands this Mac's catalog of the share folder the person picks to `hostId`, in the background.
 * The catalog is read on a thread of its own, never on main's event loop.
 */
async function startToHost(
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
    kind: 'to-host',
    root,
    thumbnailDirectory: thumbnailDirectory(),
  });
  if (!(await thread.calls.call('hasLibrary'))) {
    await thread.close();
    return { folder: root, kind: 'no-catalog' };
  }
  const host = await manager.store.getSavedHost(hostId);
  runInBackground(() =>
    runHandOverToHost({
      catalog: thread.calls,
      handOverId: handOverIdOf(hostId, root, 'to-host'),
      hostName: host?.displayName ?? 'the host',
      report,
      withHost: (send) => manager.pool.withClient(hostId, send),
    }).finally(() => thread.close()),
  );
  return { kind: 'started' };
}

/**
 * Hands this Mac's copy of `hostId`'s catalog to its catalog of the share folder the person
 * picks, in the background, so opening the share reads no photo the host already read. Both
 * catalogs are on this Mac's disk, read and written on a thread of their own.
 */
async function startFromHost(
  manager: HostManager,
  event: IpcMainInvokeEvent,
  hostId: string,
): Promise<HandOverStart> {
  const host = await manager.store.getSavedHost(hostId);
  const hostCatalog = host?.libraryId ? hostCatalogFile(hostId, host.libraryId) : null;
  if (!host || !hostCatalog || !existsSync(hostCatalog)) {
    return { kind: 'no-host-catalog' };
  }
  const shareRoot = await pickShareFolder(event);
  if (shareRoot === null) {
    return { kind: 'cancelled' };
  }
  if (isRunning) {
    return { kind: 'started' };
  }
  const thread = startHandOverThread({
    hostCatalogFile: hostCatalog,
    kind: 'to-share',
    shareCatalogFile: photoIndexFile(),
    shareRoot,
  });
  if (!(await thread.calls.call('hasLibrary'))) {
    await thread.close();
    return { kind: 'no-host-catalog' };
  }
  runInBackground(() =>
    runHandOverToShare({
      catalogs: thread.calls,
      handOverId: handOverIdOf(hostId, shareRoot, 'from-host'),
      hostName: host.displayName,
      report,
    }).finally(() => thread.close()),
  );
  return { kind: 'started' };
}

/** Registers the hand-over's IPC handlers, which hand a library's catalog over either way. */
export function registerHandOverAPI(manager: HostManager): void {
  ipcMain.handle(HAND_OVER_CHANNELS.startToHost, (event, hostId: unknown) => {
    requireRendererSender(event);
    return startToHost(manager, event, parseHostId(hostId));
  });
  ipcMain.handle(HAND_OVER_CHANNELS.startFromHost, (event, hostId: unknown) => {
    requireRendererSender(event);
    return startFromHost(manager, event, parseHostId(hostId));
  });
  ipcMain.handle(HAND_OVER_CHANNELS.activity, (event) => {
    requireRendererSender(event);
    return activity;
  });
}
