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
import { HOST_CHANNELS, type SavedHost } from '@prism/shared';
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

/** Answers a window's call, given its arguments, which it checks before it does anything. */
type HostCall = (...args: unknown[]) => unknown;

/** What each call of a window does with `manager`. */
function hostCalls(manager: HostManager): Record<HostInvokeChannel, HostCall> {
  return {
    [HOST_CHANNELS.approveMassChange]: (input) =>
      approveMassChange(manager.apiDeps(), parseApproveMassChangeInput(input)),
    [HOST_CHANNELS.browseFolders]: (hostId, folderPath) =>
      manager.browseFolders(parseHostId(hostId), parseNullableHostPath(folderPath)),
    [HOST_CHANNELS.closePairingWindow]: (hostId) => manager.closePairingWindow(parseHostId(hostId)),
    [HOST_CHANNELS.discoveredHosts]: () => manager.discoveredHosts(),
    [HOST_CHANNELS.getStatus]: (hostId) => manager.getStatus(parseHostId(hostId)),
    [HOST_CHANNELS.listDevices]: (hostId) => manager.listDevices(parseHostId(hostId)),
    [HOST_CHANNELS.localDevice]: () => manager.localDevice(),
    [HOST_CHANNELS.followPrimary]: (input) =>
      followPrimary(manager.apiDeps(), parseMirrorAndPrimary(input)),
    [HOST_CHANNELS.makeMirror]: (input) =>
      makeHostMirror(manager.apiDeps(), parseMakeMirrorInput(input)),
    [HOST_CHANNELS.makePrimary]: (hostId) => manager.makePrimary(parseHostId(hostId)),
    [HOST_CHANNELS.mirrorStatus]: (hostId) =>
      fetchMirrorStatus(manager.apiDeps(), parseHostId(hostId)),
    [HOST_CHANNELS.movePrimary]: (input) =>
      movePrimary(manager.apiDeps(), parseMirrorAndPrimary(input)),
    [HOST_CHANNELS.openPairingWindow]: (input) =>
      manager.openPairingWindow(parseOpenPairingWindowInput(input)),
    [HOST_CHANNELS.pair]: (input) => manager.pair(parsePairHostInput(input)),
    [HOST_CHANNELS.promoteMirror]: (input) =>
      promoteMirror(manager.apiDeps(), parseMirrorAndPrimary(input)),
    [HOST_CHANNELS.removeSavedHost]: (hostId) => manager.removeSavedHost(parseHostId(hostId)),
    [HOST_CHANNELS.renameDevice]: (input) =>
      manager.renameDevice(parseRenamePairedDeviceInput(input)),
    [HOST_CHANNELS.revokeDevice]: (input) =>
      manager.revokeDevice(parseRevokePairedDeviceInput(input)),
    [HOST_CHANNELS.savedHosts]: () => manager.savedHosts(),
    [HOST_CHANNELS.setKeptDays]: (input) =>
      setMirrorKeptDays(manager.apiDeps(), parseKeptDaysInput(input)),
    [HOST_CHANNELS.setLibraryRoot]: (input) =>
      manager.setLibraryRoot(parseSetHostLibraryRootInput(input)),
    [HOST_CHANNELS.startDiscovery]: () => manager.startDiscovery(),
    [HOST_CHANNELS.stopDiscovery]: () => manager.stopDiscovery(),
    [HOST_CHANNELS.updateAddresses]: (input) =>
      manager.updateAddresses(parseUpdateHostAddressesInput(input)),
    [HOST_CHANNELS.updateDeviceRole]: (input) =>
      manager.updateDeviceRole(parseUpdatePairedDeviceRoleInput(input)),
    [HOST_CHANNELS.updatePrimaryAddress]: (input) =>
      updateMirrorPrimaryAddress(manager.apiDeps(), parseMirrorAndPrimary(input)),
    [HOST_CHANNELS.wake]: (hostId) => manager.wakeHost(parseHostId(hostId)),
  };
}

/**
 * Builds the IPC handlers for `HostManager`. Each checks that the call came from the app's own
 * window before anything else.
 */
export function createHostIpcHandlers(
  manager: HostManager,
  checkSender: (event: SenderCheckEvent) => void = requireRendererSender,
): Record<HostInvokeChannel, HostIpcHandler> {
  const handlers = Object.entries(hostCalls(manager)).map(([channel, call]) => {
    const handler: HostIpcHandler = (event, ...args) => {
      checkSender(event);
      return call(...args);
    };
    return [channel, handler] as const;
  });
  return Object.fromEntries(handlers) as Record<HostInvokeChannel, HostIpcHandler>;
}

let activeManager: HostManager | null = null;
const windowDiscoveryLeases = new Map<number, () => void>();

function releaseWindowDiscovery(owner: number): void {
  windowDiscoveryLeases.get(owner)?.();
  windowDiscoveryLeases.delete(owner);
}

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

  const trackedWindows = new Set<number>();
  const trackWindow = (event: IpcMainInvokeEvent): number => {
    const owner = event.sender.id;
    if (!trackedWindows.has(owner)) {
      trackedWindows.add(owner);
      event.sender.on('did-start-navigation', (_navigationEvent, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) {
          releaseWindowDiscovery(owner);
        }
      });
      event.sender.once('destroyed', () => {
        releaseWindowDiscovery(owner);
        trackedWindows.delete(owner);
      });
    }
    return owner;
  };

  const handlers = createHostIpcHandlers(manager);
  for (const [channel, handler] of Object.entries(handlers)) {
    if (channel === HOST_CHANNELS.startDiscovery) {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent) => {
        requireRendererSender(event);
        const owner = trackWindow(event);
        if (!windowDiscoveryLeases.has(owner)) {
          windowDiscoveryLeases.set(owner, manager.discovery.retain());
        }
      });
    } else if (channel === HOST_CHANNELS.stopDiscovery) {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent) => {
        requireRendererSender(event);
        releaseWindowDiscovery(event.sender.id);
      });
    } else {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) =>
        handler(event, ...args),
      );
    }
  }

  manager.onSavedHostsChange((hosts) => {
    broadcastToWindows(HOST_CHANNELS.savedChanged, hosts);
  });
  manager.onDiscoveredHostsChange((hosts) => {
    broadcastToWindows(HOST_CHANNELS.discoveredChanged, hosts);
  });

  return manager;
}

/** Subscribes to changes in saved hosts so open host libraries receive fresh addresses. */
export function onSavedHostsChange(listener: (hosts: SavedHost[]) => void): () => void {
  return activeManager ? activeManager.onSavedHostsChange(listener) : () => null;
}

/** Keeps mDNS discovery active while an open host library is offline; returns its release callback. */
export function retainDiscoveryForOfflineHost(): () => void {
  return activeManager ? activeManager.discovery.retainForOfflineHost() : () => null;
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
  windowDiscoveryLeases.clear();
  const manager = activeManager;
  activeManager = null;
  if (manager) {
    manager.close().catch(() => null);
  }
}
