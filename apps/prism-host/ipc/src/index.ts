import type {
  ControlPairingWindow,
  ControlResetOwnershipResponse,
  ControlSettingsUpdateResponse,
  HostControlStatus,
  HostLogEntry,
  PersistedHostSettings,
} from '@prism/host-service/control';
import type { DeviceRole, HostFolderBrowseResponse, PairedDevice } from '@prism/sync';

export type {
  HostControlStatus,
  HostLogCategory,
  HostLogEntry,
  HostLogLevel,
  KeepAwakeMode,
  PersistedHostSettings,
  RemoteReachability,
} from '@prism/host-service/control';

/** Maximum structured log entries held in the tray app's memory (matches host ring buffer). */
export const MAX_TRAY_LOGS = 500;

/** Connection lifecycle between the tray app and the local Prism Host control API. */
export type HostConnectionState =
  | { kind: 'starting'; managedByTray: boolean; message: string }
  | { kind: 'connected'; managedByTray: boolean; status: HostControlStatus }
  | { kind: 'stopped'; managedByTray: boolean; message: string }
  | { kind: 'error'; managedByTray: boolean; message: string };

/** Complete live snapshot synchronized from the main process to the settings window. */
export interface HostTrayState {
  /** Current host connection state and latest control status when connected. */
  connection: HostConnectionState;
  /** Resolved Prism Host data directory watched for `control.json`. */
  dataDir: string;
  /** Recent structured host log entries (bounded to `MAX_TRAY_LOGS`). */
  logs: readonly HostLogEntry[];
  /** True when the tray app itself spawned the currently running host process. */
  managedByTray: boolean;
  /** True when the tray app is set to launch automatically on OS sign-in. */
  startOnLogin: boolean;
}

/** Response from configuring the library folder root over the control API. */
export interface SetLibraryRootResponse {
  /** Stable library identifier once initialized, or `null` if unavailable. */
  libraryId: string | null;
  /** Absolute library folder path now configured on the host. */
  libraryRootPath: string | null;
}

/** IPC channel names shared between the tray main process and sandboxed preload script. */
export const HOST_TRAY_CHANNELS = {
  accentColor: 'host-tray:accent-color',
  accentColorChanged: 'host-tray:accent-color-changed',
  browseFolders: 'host-tray:browse-folders',
  clearLogsView: 'host-tray:clear-logs-view',
  closePairingWindow: 'host-tray:close-pairing-window',
  copyText: 'host-tray:copy-text',
  getState: 'host-tray:get-state',
  openPairingWindow: 'host-tray:open-pairing-window',
  renameDevice: 'host-tray:rename-device',
  resetOwnership: 'host-tray:reset-ownership',
  restartHost: 'host-tray:restart-host',
  revokeDevice: 'host-tray:revoke-device',
  setLibraryRoot: 'host-tray:set-library-root',
  setStartOnLogin: 'host-tray:set-start-on-login',
  startHost: 'host-tray:start-host',
  stateChanged: 'host-tray:state-changed',
  stopHost: 'host-tray:stop-host',
  updateDeviceRole: 'host-tray:update-device-role',
  updateSettings: 'host-tray:update-settings',
} as const;

/** Typed preload bridge exposed to the settings window as `window.hostTray`. */
export interface HostTrayAPI {
  browseFolders: (folderPath: string | null) => Promise<HostFolderBrowseResponse>;
  clearLogsView: () => Promise<void>;
  closePairingWindow: () => Promise<{ closed: boolean }>;
  copyText: (text: string) => Promise<void>;
  getAccentColor: () => Promise<string | null>;
  getState: () => Promise<HostTrayState>;
  onAccentColorChange: (listener: (color: string | null) => void) => () => void;
  onStateChange: (listener: (state: HostTrayState) => void) => () => void;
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
  updateSettings: (patch: PersistedHostSettings) => Promise<ControlSettingsUpdateResponse>;
}
