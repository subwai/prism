import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import { ControlEventBroadcaster } from '#control/control-events';
import type { ControlRouteContext } from '#control/control-route-context';
import { HostControlServer } from '#control/control-server';
import type { ControlResetOwnershipResponse, ControlSettingsUpdateResponse } from '#control/types';
import type { HostLibraryRuntime } from '#library/host-library';
import { readMirrorStatus } from '#mirror/mirror-status';
import { changePrimaryAddress } from '#mirror/primary/change-primary-address';
import { HostControlStatusReader } from '#server/host-control-status';
import type { HostRoleContext } from '#server/host-role-context';
import { configureHostLibraryRoot, type PrismHostDependencies } from '#server/library-lifecycle';
import { makeMirror } from '#server/make-mirror';
import { makePrimaryAtHost } from '#server/make-primary';
import {
  changeDeviceRole,
  closePairingWindow,
  openPairingWindow,
  type OwnerActionContext,
  renameDevice,
  revokeDevice,
} from '#server/owner-actions';
import type { PersistedHostSettings } from '#settings';
import { HOST_PRISM_VERSION } from '#version';

/** What a mirror made at the host itself calls its copy's folder, as it knows no name for it. */
const MIRROR_FOLDER_NAME = 'Photos';

/** Callbacks from `PrismHost` used by the loopback control server bridge. */
export interface HostControlCallbacks {
  configureLibraryRuntime: (updated: LoadedHostIdentity) => Promise<void>;
  getIdentity: () => LoadedHostIdentity;
  getLibrary: () => HostLibraryRuntime | null;
  refreshAfterStateChange: () => void;
  requestShutdown: () => void;
  resetOwnership: (ttlMs?: number) => ControlResetOwnershipResponse;
  setIdentity: (identity: LoadedHostIdentity) => void;
  updateSettings: (patch: PersistedHostSettings) => Promise<ControlSettingsUpdateResponse>;
}

/**
 * Starts the loopback `HostControlServer`, which the host's own window and command line talk to,
 * and its `ControlEventBroadcaster`, both answering from the live `PrismHost`.
 */
export async function startHostControlServer(
  deps: PrismHostDependencies,
  callbacks: HostControlCallbacks,
): Promise<{ controlEvents: ControlEventBroadcaster; controlServer: HostControlServer }> {
  const status = new HostControlStatusReader(deps, callbacks);
  const controlEvents = new ControlEventBroadcaster({
    getStatus: () => status.read(),
    heartbeatIntervalMs: deps.options.controlHeartbeatIntervalMs,
    logBuffer: deps.logBuffer,
    nowMs: deps.nowMs,
  });
  const context: ControlRouteContext = {
    allowedBrowseRoots: deps.options.allowedBrowseRoots,
    events: controlEvents,
    getFreshStatus: () => status.readFresh(),
    logBuffer: deps.logBuffer,
    requestShutdown: callbacks.requestShutdown,
    resetOwnership: callbacks.resetOwnership,
    updateSettings: callbacks.updateSettings,
    ...deviceControls(deps, callbacks),
    ...libraryControls(deps, callbacks),
    ...libraryRoleControls(deps, callbacks),
  };

  try {
    const controlServer = await HostControlServer.start({
      context,
      controlDir: deps.options.controlDir ?? deps.options.dataDir,
      startedAtMs: deps.startedAtMs,
    });
    return { controlEvents, controlServer };
  } catch (error) {
    controlEvents.close();
    throw error;
  }
}

/** Pairing new devices, and changing the ones already paired. */
function deviceControls(
  deps: PrismHostDependencies,
  callbacks: HostControlCallbacks,
): Pick<
  ControlRouteContext,
  'closePairingWindow' | 'openPairingWindow' | 'renameDevice' | 'revokeDevice' | 'updateDeviceRole'
> {
  const context: OwnerActionContext = {
    db: deps.db,
    getLibraryRuntime: callbacks.getLibrary,
    logBuffer: deps.logBuffer,
    nowMs: deps.nowMs,
    onHostStateChanged: callbacks.refreshAfterStateChange,
    pairingState: deps.pairingState,
  };
  return {
    closePairingWindow: () => closePairingWindow(context),
    openPairingWindow: (wanted) => openPairingWindow(context, wanted),
    renameDevice: (change) => renameDevice(context, change),
    revokeDevice: (deviceId) => revokeDevice(context, deviceId),
    updateDeviceRole: (change) => changeDeviceRole(context, change),
  };
}

/** What can be asked of the open library: its thumbnails, its waiting notes and its copying. */
function libraryControls(
  deps: PrismHostDependencies,
  callbacks: HostControlCallbacks,
): Pick<
  ControlRouteContext,
  'approveMassChange' | 'changePrimaryAddress' | 'clearThumbnails' | 'getMirrorStatus' | 'getNotes'
> {
  return {
    approveMassChange: (throughSequence) => {
      const mirror = callbacks.getLibrary()?.mirror;
      mirror?.approveMassChange(throughSequence);
      return Boolean(mirror);
    },
    changePrimaryAddress: (primaryOrigin) =>
      changePrimaryAddress({
        db: deps.db,
        host: callbacks.getIdentity(),
        logBuffer: deps.logBuffer,
        primaryOrigins: [primaryOrigin],
        puller: callbacks.getLibrary()?.mirror ?? null,
      }),
    clearThumbnails: async () => {
      const library = callbacks.getLibrary();
      if (!library) {
        return false;
      }
      await library.thumbnails.clear();
      deps.logBuffer.info('library', 'Cleared the stored thumbnails.');
      callbacks.refreshAfterStateChange();
      return true;
    },
    getMirrorStatus: () => {
      const mirror = callbacks.getLibrary()?.mirror;
      return mirror ? readMirrorStatus(deps.db, mirror.problem) : null;
    },
    // A primary that just stepped down has its library open as a primary's for a moment longer.
    getNotes: () =>
      callbacks.getIdentity().role === 'primary'
        ? (callbacks.getLibrary()?.primary?.notes ?? null)
        : null,
  };
}

/** Choosing the library's folder, and whether this host is its primary or a mirror. */
function libraryRoleControls(
  deps: PrismHostDependencies,
  callbacks: HostControlCallbacks,
): Pick<ControlRouteContext, 'configureLibraryRoot' | 'makeMirror' | 'makePrimary'> {
  const context: HostRoleContext = {
    allowedBrowseRoots: deps.options.allowedBrowseRoots,
    db: deps.db,
    getHostIdentity: callbacks.getIdentity,
    logBuffer: deps.logBuffer,
    onHostStateChanged: callbacks.refreshAfterStateChange,
    onLibraryConfigured: callbacks.configureLibraryRuntime,
    prismVersion: deps.options.prismVersion ?? HOST_PRISM_VERSION,
    refreshHostIdentity: () => {
      const reloaded = loadOrCreateHostIdentity(deps.db);
      callbacks.setIdentity(reloaded);
      return reloaded;
    },
  };
  return {
    configureLibraryRoot: (folderPath) =>
      configureHostLibraryRoot({
        ...context,
        folderPath,
        getLibraryRuntime: callbacks.getLibrary,
      }),
    makeMirror: ({ code, isExistingCopy, location, primaryOrigin }) =>
      makeMirror(context, {
        code,
        folderName: MIRROR_FOLDER_NAME,
        isExistingCopy,
        location,
        primaryKey: null,
        primaryOrigins: [primaryOrigin],
      }),
    makePrimary: () => makePrimaryAtHost(context, deps.nowMs()),
  };
}
