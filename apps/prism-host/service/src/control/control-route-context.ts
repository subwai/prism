import type { DeviceMutationResult } from '#auth/devices';
import type { ControlEventBroadcaster } from '#control/control-events';
import type { HostLogBuffer } from '#control/log-buffer';
import type {
  ControlPairingWindow,
  ControlResetOwnershipResponse,
  ControlSettingsUpdateResponse,
  HostControlStatus,
} from '#control/types';
import type { ChangePrimaryAddressResult } from '#mirror/primary/change-primary-address';
import type { HostNotes } from '#notes/host-notes';
import type { MakeMirrorResult } from '#server/make-mirror';
import type { MakePrimaryAtHostResult } from '#server/make-primary';
import type { MakeMirrorAtHostRequest } from '#server/routes/api-schemas';
import type { PersistedHostSettings } from '#settings';
import type { DeviceRole, MirrorStatus } from '@prism/sync';

/** Result of configuring the library root folder via the local control API. */
export type ConfigureLibraryRootResult =
  | { kind: 'ok'; libraryId: string | null; libraryRootPath: string | null }
  | { kind: 'error'; message: string; status: number };

/** Live host operations exposed to the loopback control HTTP routes. */
export interface ControlRouteContext {
  allowedBrowseRoots?: readonly string[];
  /** Lets this mirror apply the mass change it stopped at; answers `false` if it isn't a mirror. */
  approveMassChange: (throughSequence: number) => boolean;
  /** Has this mirror follow its primary at another address, `https://host:port`. */
  changePrimaryAddress: (primaryOrigin: string) => Promise<ChangePrimaryAddressResult>;
  /** Deletes the stored thumbnails; answers `false` if no library is open. */
  clearThumbnails: () => Promise<boolean>;
  closePairingWindow: () => boolean;
  configureLibraryRoot: (folderPath: string) => Promise<ConfigureLibraryRootResult>;
  events: ControlEventBroadcaster;
  getFreshStatus: () => Promise<HostControlStatus>;
  /** How this mirror's copy is doing, or `null` if the host isn't a mirror. */
  getMirrorStatus: () => MirrorStatus | null;
  /** The devices' notes this primary applies, or `null` if the host isn't a primary. */
  getNotes: () => HostNotes | null;
  logBuffer: HostLogBuffer;
  /** Makes this host a mirror of the primary at the address given. */
  makeMirror: (wanted: MakeMirrorAtHostRequest) => Promise<MakeMirrorResult>;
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
