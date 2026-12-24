import { type HostLaunchInfo, HostManager } from '#hosts/manager';
import {
  approveMassChange,
  fetchMirrorStatus,
  followPrimary,
  makeHostMirror,
  setMirrorKeptDays,
  updateMirrorPrimaryAddress,
} from '#hosts/roles/mirrors';
import { movePrimary } from '#hosts/roles/move-primary';
import { promoteMirror } from '#hosts/roles/promote-mirror';
import {
  parseApproveMassChangeInput,
  parseDecideEditInput,
  parseHostId,
  parseKeptDaysInput,
  parseMakeMirrorInput,
  parseMirrorAndPrimary,
  parseNullableHostPath,
  parseOpenPairingWindowInput,
  parsePairHostInput,
  parseRenamePairedDeviceInput,
  parseRevokePairedDeviceInput,
  parseSetHostLibraryRootInput,
  parseUpdateHostAddressesInput,
  parseUpdatePairedDeviceRoleInput,
} from '#hosts/validate';
import { isRendererURL } from '#renderer-url';
import { HOST_CHANNELS } from '@prism/shared';
import type { EditingRoles, StreamRequestOptions, SyncStreamResponse } from '@prism/sync';
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';

const HOSTS_DIRECTORY_NAME = 'hosts';
const ORIGIN_ERROR = 'Host API is only available to the application window.';

/** Subset of `IpcMainInvokeEvent` needed to verify that a call came from the app's own window. */
export interface SenderCheckEvent {
  sender: {
    mainFrame: unknown;
  };
  senderFrame: { url: string } | null;
}

/** Verifies that an IPC call came from the application window's own main frame. */
export function requireRendererSender(
  event: SenderCheckEvent,
  isAllowedUrl: (url: string) => boolean = isRendererURL,
): void {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || !isAllowedUrl(frame.url)) {
    throw new Error(ORIGIN_ERROR);
  }
}

type HostInvokeChannel = Exclude<
  (typeof HOST_CHANNELS)[keyof typeof HOST_CHANNELS],
  typeof HOST_CHANNELS.discoveredChanged | typeof HOST_CHANNELS.savedChanged
>;

export type HostIpcHandler = (event: SenderCheckEvent, ...args: unknown[]) => unknown;

/**
 * Builds the validated IPC handlers for `HostManager`, checking the sender origin and every
 * argument with Valibot before forwarding to `manager`.
 */
export function createHostIpcHandlers(
  manager: HostManager,
  checkSender: (event: SenderCheckEvent) => void = requireRendererSender,
): Record<HostInvokeChannel, HostIpcHandler> {
  return {
    [HOST_CHANNELS.approveMassChange]: (event, input) => {
      checkSender(event);
      return approveMassChange(manager.apiDeps(), parseApproveMassChangeInput(input));
    },
    [HOST_CHANNELS.browseFolders]: (event, hostId, folderPath) => {
      checkSender(event);
      return manager.browseFolders(parseHostId(hostId), parseNullableHostPath(folderPath));
    },
    [HOST_CHANNELS.closePairingWindow]: (event, hostId) => {
      checkSender(event);
      return manager.closePairingWindow(parseHostId(hostId));
    },
    [HOST_CHANNELS.discoveredHosts]: (event) => {
      checkSender(event);
      return manager.discoveredHosts();
    },
    [HOST_CHANNELS.getStatus]: (event, hostId) => {
      checkSender(event);
      return manager.getStatus(parseHostId(hostId));
    },
    [HOST_CHANNELS.listDevices]: (event, hostId) => {
      checkSender(event);
      return manager.listDevices(parseHostId(hostId));
    },
    [HOST_CHANNELS.localDevice]: (event) => {
      checkSender(event);
      return manager.localDevice();
    },
    [HOST_CHANNELS.decideEdit]: (event, input) => {
      checkSender(event);
      return manager.decideEdit(parseDecideEditInput(input));
    },
    [HOST_CHANNELS.editsForOwner]: (event, hostId) => {
      checkSender(event);
      return manager.editsForOwner(parseHostId(hostId));
    },
    [HOST_CHANNELS.followPrimary]: (event, input) => {
      checkSender(event);
      return followPrimary(manager.apiDeps(), parseMirrorAndPrimary(input));
    },
    [HOST_CHANNELS.makeMirror]: (event, input) => {
      checkSender(event);
      return makeHostMirror(manager.apiDeps(), parseMakeMirrorInput(input));
    },
    [HOST_CHANNELS.makePrimary]: (event, hostId) => {
      checkSender(event);
      return manager.makePrimary(parseHostId(hostId));
    },
    [HOST_CHANNELS.mirrorStatus]: (event, hostId) => {
      checkSender(event);
      return fetchMirrorStatus(manager.apiDeps(), parseHostId(hostId));
    },
    [HOST_CHANNELS.movePrimary]: (event, input) => {
      checkSender(event);
      return movePrimary(manager.apiDeps(), parseMirrorAndPrimary(input));
    },
    [HOST_CHANNELS.openPairingWindow]: (event, input) => {
      checkSender(event);
      return manager.openPairingWindow(parseOpenPairingWindowInput(input));
    },
    [HOST_CHANNELS.pair]: (event, input) => {
      checkSender(event);
      return manager.pair(parsePairHostInput(input));
    },
    [HOST_CHANNELS.promoteMirror]: (event, input) => {
      checkSender(event);
      return promoteMirror(manager.apiDeps(), parseMirrorAndPrimary(input));
    },
    [HOST_CHANNELS.removeSavedHost]: (event, hostId) => {
      checkSender(event);
      return manager.removeSavedHost(parseHostId(hostId));
    },
    [HOST_CHANNELS.renameDevice]: (event, input) => {
      checkSender(event);
      return manager.renameDevice(parseRenamePairedDeviceInput(input));
    },
    [HOST_CHANNELS.revokeDevice]: (event, input) => {
      checkSender(event);
      return manager.revokeDevice(parseRevokePairedDeviceInput(input));
    },
    [HOST_CHANNELS.savedHosts]: (event) => {
      checkSender(event);
      return manager.savedHosts();
    },
    [HOST_CHANNELS.setKeptDays]: (event, input) => {
      checkSender(event);
      return setMirrorKeptDays(manager.apiDeps(), parseKeptDaysInput(input));
    },
    [HOST_CHANNELS.setLibraryRoot]: (event, input) => {
      checkSender(event);
      return manager.setLibraryRoot(parseSetHostLibraryRootInput(input));
    },
    [HOST_CHANNELS.startDiscovery]: (event) => {
      checkSender(event);
      manager.startDiscovery();
    },
    [HOST_CHANNELS.stopDiscovery]: (event) => {
      checkSender(event);
      manager.stopDiscovery();
    },
    [HOST_CHANNELS.updateAddresses]: (event, input) => {
      checkSender(event);
      return manager.updateAddresses(parseUpdateHostAddressesInput(input));
    },
    [HOST_CHANNELS.updateDeviceRole]: (event, input) => {
      checkSender(event);
      return manager.updateDeviceRole(parseUpdatePairedDeviceRoleInput(input));
    },
    [HOST_CHANNELS.updatePrimaryAddress]: (event, input) => {
      checkSender(event);
      return updateMirrorPrimaryAddress(manager.apiDeps(), parseMirrorAndPrimary(input));
    },
    [HOST_CHANNELS.wake]: (event, hostId) => {
      checkSender(event);
      return manager.wakeHost(parseHostId(hostId));
    },
  };
}

let activeManager: HostManager | null = null;

export function broadcastToWindows(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  }
}

/** Registers the main-process host manager and its IPC handlers for renderer windows. */
export function registerHostsAPI(): HostManager {
  if (activeManager) {
    return activeManager;
  }

  const manager = new HostManager({
    dataDirectory: path.join(app.getPath('userData'), HOSTS_DIRECTORY_NAME),
    isDevelopmentBuild: !app.isPackaged,
    prismVersion: app.getVersion(),
  });
  activeManager = manager;

  const handlers = createHostIpcHandlers(manager);
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) =>
      handler(event, ...args),
    );
  }

  manager.onSavedHostsChange((hosts) => {
    broadcastToWindows(HOST_CHANNELS.savedChanged, hosts);
  });
  manager.onDiscoveredHostsChange((hosts) => {
    broadcastToWindows(HOST_CHANNELS.discoveredChanged, hosts);
  });

  return manager;
}

/** What it takes to launch `host-worker` for `hostId`; see `HostLaunchInfo`. */
export function getHostLaunchInfo(hostId: string): Promise<HostLaunchInfo> {
  if (!activeManager) {
    return Promise.reject(new Error('Host manager is not initialized.'));
  }
  return activeManager.getLaunchInfo(hostId);
}

/**
 * Remembers the roles that `hostId` and this computer on it have, as a host worker heard them, so
 * the library opens with the right edit rights next time.
 */
export function rememberRoles(hostId: string, roles: EditingRoles): Promise<void> {
  return activeManager ? activeManager.rememberRoles(hostId, roles) : Promise.resolve();
}

/** Opens a multiplexed HTTP/2 media stream through the active `HostManager`'s connection pool. */
export function openHostMediaStream(
  hostId: string,
  options: StreamRequestOptions,
): Promise<SyncStreamResponse> {
  if (!activeManager) {
    return Promise.reject(new Error('Host manager is not initialized.'));
  }
  return activeManager.openMediaStream(hostId, options);
}

/** Waits for all queued host store writes to finish before the app quits. */
export function hostsWritten(): Promise<unknown> {
  return activeManager ? activeManager.flush() : Promise.resolve();
}

/** Stops mDNS discovery and closes all active HTTP/2 host connections before quitting. */
export function closeHosts(): void {
  const manager = activeManager;
  activeManager = null;
  if (manager) {
    manager.close().catch(() => null);
  }
}
