import type { DeviceMutationResult } from '#auth/devices';
import type { ControlEventBroadcaster } from '#control/control-events';
import type { HostLogBuffer } from '#control/log-buffer';
import type {
  ControlPairingWindow,
  ControlResetOwnershipResponse,
  ControlSettingsUpdateResponse,
  HostControlStatus,
} from '#control/types';
import type { MakePrimaryAtHostResult } from '#server/make-primary';
import type { PersistedHostSettings } from '#settings';
import type { DeviceRole } from '@prism/sync';

/** Result of configuring the library root folder via the local control API. */
export type ConfigureLibraryRootResult =
  | { kind: 'ok'; libraryId: string | null; libraryRootPath: string | null }
  | { kind: 'error'; message: string; status: number };

/** Live host operations exposed to the loopback control HTTP routes. */
export interface ControlRouteContext {
  allowedBrowseRoots?: readonly string[];
  /** Deletes the stored thumbnails; answers `false` if no library is open. */
  clearThumbnails: () => Promise<boolean>;
  closePairingWindow: () => boolean;
  configureLibraryRoot: (folderPath: string) => Promise<ConfigureLibraryRootResult>;
  events: ControlEventBroadcaster;
  getFreshStatus: () => Promise<HostControlStatus>;
  logBuffer: HostLogBuffer;
  /** Makes this host its library's primary, while the library has none. */
  makePrimary: () => Promise<MakePrimaryAtHostResult>;
  openPairingWindow: (options: { role: DeviceRole; ttlMs?: number }) => ControlPairingWindow;
  renameDevice: (options: { deviceId: string; name: string }) => DeviceMutationResult;
  requestShutdown: () => void;
  resetOwnership: (ttlMs?: number) => ControlResetOwnershipResponse;
  revokeDevice: (deviceId: string) => DeviceMutationResult;
  updateDeviceRole: (options: { deviceId: string; role: DeviceRole }) => DeviceMutationResult;
  updateSettings: (patch: PersistedHostSettings) => Promise<ControlSettingsUpdateResponse>;
}
