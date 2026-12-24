import {
  changeHostPairedDeviceRole,
  listHostPairedDevices,
  renameHostPairedDevice,
  revokeHostPairedDevice,
} from '#auth/devices';
import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import {
  closeHostPairingWindow,
  isPairingWindowOpen,
  openHostPairingWindow,
  type PairingState,
} from '#auth/pairing-window';
import { ControlEventBroadcaster } from '#control/control-events';
import type { ControlRouteContext } from '#control/control-route-context';
import { HostControlServer } from '#control/control-server';
import type {
  ControlPairingWindow,
  ControlResetOwnershipResponse,
  ControlSettingsUpdateResponse,
  HostControlStatus,
} from '#control/types';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import { isLibraryFolderOnline, readHostDiskSpace } from '#disk/path-safety';
import type { HostLibraryRuntime } from '#library/host-library';
import { changePrimaryAddress } from '#mirror/change-primary-address';
import { readMirrorStatus } from '#mirror/mirror-status';
import type { HostRoleContext } from '#server/host-role-context';
import { configureHostLibraryRoot, type PrismHostDependencies } from '#server/library-lifecycle';
import { makeMirror } from '#server/make-mirror';
import { makePrimaryAtHost } from '#server/make-primary';
import { idleHostActivity } from '#server/status-routes';
import type { PersistedHostSettings } from '#settings';
import { HOST_PRISM_VERSION } from '#version';
import type { DiskSpace } from '@prism/sync';

/** What a mirror made at the host itself calls its copy's folder, as it knows no name for it. */
const MIRROR_FOLDER_NAME = 'Photos';

function readOpenPairingWindow(
  pairingState: PairingState,
  nowMs: number,
): ControlPairingWindow | null {
  const window = pairingState.activeWindow;
  if (!window || !isPairingWindowOpen(pairingState, nowMs)) {
    return null;
  }
  return {
    code: window.formattedCode,
    expiresAtMs: window.expiresAtMs,
    maxAttempts: window.maxAttempts,
    role: window.role,
  };
}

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
 * Starts the loopback `HostControlServer` and its `ControlEventBroadcaster`, wiring every route
 * directly to the live `PrismHost`.
 */
export async function startHostControlServer(
  deps: PrismHostDependencies,
  callbacks: HostControlCallbacks,
): Promise<{ controlEvents: ControlEventBroadcaster; controlServer: HostControlServer }> {
  let cachedDiskSpace: DiskSpace | null = null;
  let cachedLibraryOnline = false;

  const buildStatus = (overrides?: {
    diskSpace?: DiskSpace | null;
    libraryOnline?: boolean;
  }): HostControlStatus => {
    const identity = callbacks.getIdentity();
    const runtime = callbacks.getLibrary();
    const now = deps.nowMs();
    const libraryOnline = overrides?.libraryOnline ?? runtime?.isOnline ?? cachedLibraryOnline;
    const diskSpace = overrides ? (overrides.diskSpace ?? null) : cachedDiskSpace;
    const activity = runtime
      ? runtime.currentActivity()
      : idleHostActivity(deps.events.connectedClients, now);

    const network = collectLocalNetworkAddresses();

    return {
      activity,
      address: deps.server.address,
      devices: listHostPairedDevices(deps.db),
      diskSpace,
      fingerprint: identity.spkiFingerprint,
      hostId: identity.hostId,
      isKeepingAwake: deps.keepAwake.isKeepingAwake,
      lanAddresses: network.ipv4Addresses,
      lanMacAddress: network.lanMacAddress,
      libraryId: identity.libraryId,
      libraryOnline,
      libraryRootPath: identity.libraryRootPath,
      name: identity.name,
      pairingWindow: readOpenPairingWindow(deps.pairingState, now),
      pid: process.pid,
      prismVersion: deps.options.prismVersion ?? HOST_PRISM_VERSION,
      publicAddress: deps.portMapper?.publicAddress ?? null,
      remoteReachability: deps.portMapper?.reachability ?? { kind: 'disabled' },
      restartRequired: deps.settings.port !== deps.server.address.port,
      role: identity.role,
      settings: { ...deps.settings },
      startedAtMs: deps.startedAtMs,
      storedThumbnails: runtime?.thumbnails.stored() ?? null,
    };
  };

  const controlEvents = new ControlEventBroadcaster({
    getStatus: () => buildStatus(),
    heartbeatIntervalMs: deps.options.controlHeartbeatIntervalMs,
    logBuffer: deps.logBuffer,
    nowMs: deps.nowMs,
  });

  const getFreshStatus = async (): Promise<HostControlStatus> => {
    const identity = callbacks.getIdentity();
    const runtime = callbacks.getLibrary();
    const [libraryOnline, diskSpace] = await Promise.all([
      runtime ? runtime.checkOnline() : isLibraryFolderOnline(identity.libraryRootPath),
      readHostDiskSpace(identity.libraryRootPath ?? deps.options.dataDir),
    ]);
    cachedLibraryOnline = libraryOnline;
    cachedDiskSpace = diskSpace;
    return buildStatus({ diskSpace, libraryOnline });
  };

  const refreshHostIdentity = (): LoadedHostIdentity => {
    const reloaded = loadOrCreateHostIdentity(deps.db);
    callbacks.setIdentity(reloaded);
    return reloaded;
  };

  const roleContext: HostRoleContext = {
    allowedBrowseRoots: deps.options.allowedBrowseRoots,
    db: deps.db,
    getHostIdentity: callbacks.getIdentity,
    logBuffer: deps.logBuffer,
    onHostStateChanged: callbacks.refreshAfterStateChange,
    onLibraryConfigured: callbacks.configureLibraryRuntime,
    prismVersion: deps.options.prismVersion ?? HOST_PRISM_VERSION,
    refreshHostIdentity,
  };

  const context: ControlRouteContext = {
    allowedBrowseRoots: deps.options.allowedBrowseRoots,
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
    closePairingWindow: () => {
      const closed = closeHostPairingWindow(deps.pairingState, deps.nowMs());
      if (closed) {
        deps.logBuffer.info('auth', 'Closed active pairing window.');
        callbacks.refreshAfterStateChange();
      }
      return closed;
    },
    configureLibraryRoot: (folderPath) => configureHostLibraryRoot({ ...roleContext, folderPath }),
    events: controlEvents,
    getFreshStatus,
    getMirrorStatus: () => {
      const mirror = callbacks.getLibrary()?.mirror;
      return mirror ? readMirrorStatus(deps.db, mirror.problem) : null;
    },
    // A primary that just stepped down has its library open as a primary's for a moment longer.
    getNotes: () =>
      callbacks.getIdentity().role === 'primary'
        ? (callbacks.getLibrary()?.primary?.notes ?? null)
        : null,
    logBuffer: deps.logBuffer,
    makeMirror: ({ code, location, primaryOrigin }) =>
      makeMirror(roleContext, {
        code,
        folderName: MIRROR_FOLDER_NAME,
        location,
        primaryKey: null,
        primaryOrigins: [primaryOrigin],
      }),
    makePrimary: () => makePrimaryAtHost(roleContext, deps.nowMs()),
    openPairingWindow: ({ role, ttlMs }) => {
      const opened = openHostPairingWindow(deps.pairingState, {
        nowMs: deps.nowMs(),
        role,
        ttlMs,
      });
      deps.logBuffer.info('auth', `Opened ${opened.role} pairing window.`);
      callbacks.refreshAfterStateChange();
      return {
        code: opened.formattedCode,
        expiresAtMs: opened.expiresAtMs,
        maxAttempts: opened.maxAttempts,
        role: opened.role,
      };
    },
    renameDevice: ({ deviceId, name }) => {
      const outcome = renameHostPairedDevice(deps.db, { deviceId, name });
      if (outcome.kind === 'ok') {
        deps.logBuffer.info('auth', `Renamed device "${outcome.device.name}".`);
        callbacks.refreshAfterStateChange();
      }
      return outcome;
    },
    requestShutdown: callbacks.requestShutdown,
    resetOwnership: callbacks.resetOwnership,
    revokeDevice: (deviceId) => {
      const outcome = revokeHostPairedDevice(deps.db, {
        actorRole: 'owner',
        deviceId,
        nowMs: deps.nowMs(),
      });
      if (outcome.kind === 'ok') {
        deps.logBuffer.info('auth', `Revoked device "${outcome.device.name}".`);
        callbacks.refreshAfterStateChange();
      }
      return outcome;
    },
    updateDeviceRole: ({ deviceId, role }) => {
      const outcome = changeHostPairedDeviceRole(deps.db, {
        actorRole: 'owner',
        deviceId,
        role,
      });
      if (outcome.kind === 'ok') {
        deps.logBuffer.info(
          'auth',
          `Changed role of "${outcome.device.name}" to ${outcome.device.role}.`,
        );
        callbacks.refreshAfterStateChange();
      }
      return outcome;
    },
    updateSettings: callbacks.updateSettings,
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
