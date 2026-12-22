import type { HostRole } from '#hosts';

/** Free and total disk space reported by a Prism Host for its library disk. */
export interface HostDiskSpace {
  freeBytes: number;
  totalBytes: number;
}

/** Protocol and format versions supported by a Prism Host. */
export interface HostCapabilitiesInfo {
  apiVersions: number[];
  catalogEpoch: string | null;
  catalogMigrations: string[];
  changeFormats: number[];
  hostRole: HostRole;
  libraryId: string | null;
  noteFormats: number[];
  prismVersion: string;
  snapshotFormats: number[];
}

/** Live status reported by a paired Prism Host. */
export interface HostStatusInfo {
  capabilities: HostCapabilitiesInfo;
  catalogEpoch: string | null;
  diskSpace: HostDiskSpace | null;
  hostId: string;
  /** Primary LAN MAC address (`xx:xx:xx:xx:xx:xx`) reported by the host for Wake-on-LAN, if known. */
  lanMacAddress?: string | null;
  latestChangeNumber: number;
  libraryId: string | null;
  libraryOnline: boolean;
  name: string;
  pairedDeviceCount: number;
  pairingOpen: boolean;
  /** Public IP or hostname learned by the host (for example through UPnP), if known. */
  publicAddress: string | null;
  role: HostRole;
}

/**
 * What asking a paired host for its status found:
 * - `online`: the host answered with its status.
 * - `unreachable`: nothing answered, or the connection dropped.
 * - `not-paired`: the host answered but no longer accepts this computer's key, because the
 *   key was revoked or the host never paired it.
 * - `different-host`: the address answered with another host's key, such as a reinstalled
 *   host or a second copy of Prism Host with data of its own.
 * - `failed`: the host answered with any other error.
 */
export type HostStatusResult =
  | { kind: 'online'; status: HostStatusInfo }
  | { error: string; kind: 'unreachable' }
  | { kind: 'not-paired' }
  | { kind: 'different-host' }
  | { error: string; kind: 'failed' };
