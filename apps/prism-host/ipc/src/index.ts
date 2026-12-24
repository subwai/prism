import type {
  ControlHostRoleResponse,
  ControlPairingWindow,
  ControlResetOwnershipResponse,
  ControlSettingsUpdateResponse,
  HostControlStatus,
  HostLogEntry,
  MakeMirrorAtHostRequest,
  PersistedHostSettings,
} from '@prism/host-service/control';
import type { DeviceRole, MirrorStatus, UpdateNotice } from '@prism/shared';
import type { HostFolderBrowseResponse, PairedDevice } from '@prism/sync';

export type {
  HostControlStatus,
  HostLogCategory,
  HostLogEntry,
  HostLogLevel,
  KeepAwakeMode,
  MakeMirrorAtHostRequest,
  PersistedHostSettings,
  RemoteReachability,
} from '@prism/host-service/control';
export type { UpdateNotice, UpdateState } from '@prism/shared';

/** Maximum structured log entries held in the desktop app's memory (matches host ring buffer). */
export const MAX_LOG_ENTRIES = 500;

/** Connection lifecycle between the desktop app and the local Prism Host control API. */
export type HostConnectionState =
  | { kind: 'starting'; startedByApp: boolean; message: string }
  | { kind: 'connected'; startedByApp: boolean; status: HostControlStatus }
  | { kind: 'stopped'; startedByApp: boolean; message: string }
  | { kind: 'error'; startedByApp: boolean; message: string };

/** Complete live snapshot synchronized from the main process to the settings window. */
export interface HostAppState {
  /** Current host connection state and latest control status when connected. */
  connection: HostConnectionState;
  /** Resolved Prism Host data directory watched for `control.json`. */
  dataDir: string;
  /** Recent structured host log entries (bounded to `MAX_LOG_ENTRIES`). */
  logs: readonly HostLogEntry[];
  /** True when the desktop app itself spawned the currently running host process. */
  startedByApp: boolean;
  /** True when the desktop app is set to launch automatically on OS sign-in. */
  startOnLogin: boolean;
}

/** Response from configuring the library folder root over the control API. */
export interface SetLibraryRootResponse {
  /** Stable library identifier once initialized, or `null` if unavailable. */
  libraryId: string | null;
  /** Absolute library folder path now configured on the host. */
  libraryRootPath: string | null;
}

/** IPC channel names shared between the main process and sandboxed preload script. */
export const HOST_APP_CHANNELS = {
  accentColor: 'host-app:accent-color',
  accentColorChanged: 'host-app:accent-color-changed',
  approveMassChange: 'host-app:approve-mass-change',
  browseFolders: 'host-app:browse-folders',
  changePrimaryAddress: 'host-app:change-primary-address',
  clearLogsView: 'host-app:clear-logs-view',
  clearThumbnails: 'host-app:clear-thumbnails',
  closePairingWindow: 'host-app:close-pairing-window',
  copyText: 'host-app:copy-text',
  deferUpdate: 'host-app:defer-update',
  getMirrorStatus: 'host-app:get-mirror-status',
  getState: 'host-app:get-state',
  getUpdateNotice: 'host-app:get-update-notice',
  installUpdate: 'host-app:install-update',
  isUpdateReady: 'host-app:is-update-ready',
  makeMirror: 'host-app:make-mirror',
  makePrimary: 'host-app:make-primary',
  openPairingWindow: 'host-app:open-pairing-window',
  renameDevice: 'host-app:rename-device',
  resetOwnership: 'host-app:reset-ownership',
  restartHost: 'host-app:restart-host',
  revokeDevice: 'host-app:revoke-device',
  setLibraryRoot: 'host-app:set-library-root',
  setStartOnLogin: 'host-app:set-start-on-login',
  startHost: 'host-app:start-host',
  stateChanged: 'host-app:state-changed',
  stopHost: 'host-app:stop-host',
  updateDeviceRole: 'host-app:update-device-role',
  updateNotice: 'host-app:update-notice',
  updateReady: 'host-app:update-ready',
  updateSettings: 'host-app:update-settings',
} as const;

/** Typed preload bridge exposed to the settings window as `window.hostApp`. */
export interface HostAppAPI {
  /** Lets this mirror apply the mass change it stopped at, by its `approvableThroughSequence`. */
  approveMassChange: (throughSequence: number) => Promise<void>;
  browseFolders: (folderPath: string | null) => Promise<HostFolderBrowseResponse>;
  /** Has this mirror follow its primary at another address, `https://host:port`. */
  changePrimaryAddress: (primaryOrigin: string) => Promise<void>;
  clearLogsView: () => Promise<void>;
  clearThumbnails: () => Promise<{ cleared: true }>;
  closePairingWindow: () => Promise<{ closed: boolean }>;
  copyText: (text: string) => Promise<void>;
  getAccentColor: () => Promise<string | null>;
  /** How this mirror's copy of the library is doing. */
  getMirrorStatus: () => Promise<MirrorStatus>;
  getState: () => Promise<HostAppState>;
  /** Makes this host a mirror of another host's library, with its own copy of the files. */
  makeMirror: (wanted: MakeMirrorAtHostRequest) => Promise<ControlHostRoleResponse>;
  /** Makes this host its library's primary, while the library has none. */
  makePrimary: () => Promise<ControlHostRoleResponse>;
  onAccentColorChange: (listener: (color: string | null) => void) => () => void;
  onStateChange: (listener: (state: HostAppState) => void) => () => void;
  openPairingWindow: (input: { role: DeviceRole; ttlMs?: number }) => Promise<ControlPairingWindow>;
  platform: NodeJS.Platform;
  renameDevice: (input: { deviceId: string; name: string }) => Promise<{ device: PairedDevice }>;
  resetOwnership: (input?: { ttlMs?: number }) => Promise<ControlResetOwnershipResponse>;
  restartHost: () => Promise<void>;
  revokeDevice: (deviceId: string) => Promise<{ device: PairedDevice }>;
  setLibraryRoot: (folderPath: string) => Promise<SetLibraryRootResponse>;
  setStartOnLogin: (enabled: boolean) => Promise<{ startOnLogin: boolean }>;
  startHost: () => Promise<void>;
  stopHost: () => Promise<void>;
  updateDeviceRole: (input: {
    deviceId: string;
    role: DeviceRole;
  }) => Promise<{ device: PairedDevice }>;
  updates: {
    /** Puts off installing a downloaded update (including automatic idle restart) for this launch. */
    defer: () => Promise<void>;
    /** Quits, installs the downloaded update and opens Prism Host again. */
    install: () => Promise<void>;
    /** Subscribes to what checks for updates find; replays a recent notice if one is active. */
    onNotice: (listener: (notice: UpdateNotice) => void) => () => void;
    /** Calls `listener` once an update has downloaded, at once if one already has. */
    onReady: (listener: () => void) => () => void;
  };
  updateSettings: (patch: PersistedHostSettings) => Promise<ControlSettingsUpdateResponse>;
}
