import type { HostStatusResult } from '#host-status';
import type {
  ApproveMassChangeInput,
  KeptDaysInput,
  MakeMirrorInput,
  MirrorAndPrimary,
  MirrorStatus,
} from '#mirrors';
import type { DecideEditInput, EditsForOwner } from '#owner-edits';

/** Roles a paired device may hold on a Prism Host. */
export const DEVICE_ROLES = ['owner', 'member', 'viewer'] as const;
export type DeviceRole = (typeof DEVICE_ROLES)[number];

/** Roles a Prism Host itself may hold for a library. */
export const HOST_ROLES = ['primary', 'mirror', 'read-only'] as const;
export type HostRole = (typeof HOST_ROLES)[number];

/**
 * Where an open library comes from: either a local/SMB folder opened directly, or a library
 * served by a paired Prism Host.
 */
export type LibrarySource =
  | {
      kind: 'folder';
      /** Canonical path of the folder on this machine or mounted share. */
      root: string;
    }
  | {
      kind: 'host';
      /** Identifier of the paired Prism Host serving this library. */
      hostId: string;
      /** Identifier of the library on that host. */
      libraryId: string;
    };

/** Network addresses remembered for reaching a paired Prism Host at home or away. */
export interface HostAddresses {
  /** Local network IP or mDNS hostname last seen on the home network. */
  local: string | null;
  /** Public IP or address learned from the host while at home. */
  public: string | null;
  /** Optional user-entered hostname (such as a router's dynamic DNS name). */
  custom: string | null;
}

/** A paired Prism Host saved on this computer (never contains private keys). */
export interface SavedHost {
  /** Unique identifier assigned by Prism Host. */
  hostId: string;
  /** Human-readable name of the host. */
  displayName: string;
  /** Pinned SHA-256 public-key fingerprint (`sha256:<hex>`) checked on every connection. */
  fingerprint: string;
  /** Local, learned public, and optional custom addresses for connecting to this host. */
  addresses: HostAddresses;
  /** Primary LAN MAC address (`xx:xx:xx:xx:xx:xx`) learned from the host for Wake-on-LAN, if known. */
  lanMacAddress?: string;
  /** TCP port the host listens on. */
  port: number;
  /** Role this computer holds on the host. */
  role: DeviceRole;
  /** Role the host holds for its library, or `null` if unseen; only a primary takes edits. */
  hostRole: HostRole | null;
  /** Library identifier on the host, or `null` before an owner picks a library folder. */
  libraryId: string | null;
  /** Display name of the library on the host, or `null` if not yet set. */
  libraryName: string | null;
  /** When this computer paired with the host (Unix milliseconds). */
  pairedAtMs: number;
  /** When this computer last connected to the host (Unix milliseconds), or `null`. */
  lastConnectedMs: number | null;
}

/** A Prism Host discovered on the local network through mDNS. */
export interface DiscoveredHost {
  /** Unique host identifier from the host's mDNS advertisement. */
  hostId: string;
  /** Human-readable host name advertised on the local network. */
  displayName: string;
  /** IP address or local hostname resolved from the mDNS record. */
  address: string;
  /** TCP port advertised by the host. */
  port: number;
  /** The public-key fingerprint the host says it has (`sha256:<hex>`); only connecting proves it. */
  fingerprint: string | null;
  /** Host API version advertised in the TXT record, if present. */
  apiVersion: number | null;
  /** Whether this computer is already paired with this host. */
  paired: boolean;
  /** When this advertisement was most recently heard (Unix milliseconds). */
  lastSeenMs: number;
}

/** Public identity of this computer shown in pairing and device management views. */
export interface LocalDeviceInfo {
  /** Stable identifier for this Prism installation. */
  deviceId: string;
  /** Friendly name presented when pairing with a host. */
  deviceName: string;
  /** SHA-256 SPKI fingerprint (`sha256:<hex>`) of this computer's client certificate. */
  fingerprint: string;
}

/** Parameters submitted by the user to pair this computer with a Prism Host. */
export interface PairHostInput {
  /** IP address or hostname of the host. */
  address: string;
  /** TCP port of the host. */
  port: number;
  /** One-time setup or pairing code shown on the host or in an owner's app. */
  code: string;
  /** Optional friendly name for this computer; defaults to the machine's hostname. */
  deviceName?: string;
  /** Optional custom hostname (such as a dynamic DNS name) to remember for away-from-home access. */
  customAddress?: string | null;
}

/** Outcome of pairing this computer with a Prism Host. */
export type PairHostResult =
  | { kind: 'paired'; host: SavedHost }
  | { kind: 'failed'; error: string };

/** Details of an active pairing window opened on a host for another device. */
export interface PairingWindowInfo {
  /** Human-readable one-time pairing code (for example `K7M9-P4X2`). */
  code: string;
  /** Role granted to the device that completes this pairing window. */
  role: DeviceRole;
  /** When the pairing window expires (Unix milliseconds). */
  expiresAtMs: number;
  /** Maximum failed attempts allowed before the pairing window locks. */
  maxAttempts: number;
}

/** Request to open a single-use pairing window on a host. */
export interface OpenPairingWindowInput {
  hostId: string;
  role: DeviceRole;
  /** Optional duration in milliseconds before the pairing window expires. */
  ttlMs?: number;
}

/** A device paired with a Prism Host, shown in the host's device list. */
export interface PairedDeviceInfo {
  deviceId: string;
  name: string;
  role: DeviceRole;
  publicKeyFingerprint: string;
  pairedAtMs: number;
  lastSeenMs: number | null;
  revokedAtMs: number | null;
}

/** Request to rename a paired device on a host. */
export interface RenamePairedDeviceInput {
  hostId: string;
  deviceId: string;
  name: string;
}

/** Request to change a paired device's role on a host. */
export interface UpdatePairedDeviceRoleInput {
  hostId: string;
  deviceId: string;
  role: DeviceRole;
}

/** Request to revoke a paired device so its key stops working at once. */
export interface RevokePairedDeviceInput {
  hostId: string;
  deviceId: string;
}

/** One folder or drive shown when browsing a host's own disks. */
export interface HostDiskFolderEntry {
  name: string;
  /** Whether it is a whole disk. Left out for a folder, and by older hosts. */
  isDrive?: boolean;
  path: string;
  hasSubfolders: boolean;
  readable: boolean;
}

/** Folders returned when browsing a path (or root drives) on a host's disk. */
export interface HostFolderBrowseResult {
  currentPath: string | null;
  parentPath: string | null;
  entries: HostDiskFolderEntry[];
}

/** Request to set the library root folder on a host (owner only). */
export interface SetHostLibraryRootInput {
  hostId: string;
  /** Absolute folder path on the host's disk. */
  path: string;
}

/** Confirmation returned after setting a host's library root folder. */
export interface SetHostLibraryRootResult {
  hostId: string;
  libraryId: string;
  libraryName: string;
}

/** Request to update a saved host's optional custom hostname/IP (such as a DDNS name) or port. */
export interface UpdateHostAddressesInput {
  hostId: string;
  /** Dynamic DNS hostname, IPv4/IPv6 address (optionally with `:port`), `null` to clear, or omitted to leave unchanged. */
  customAddress?: string | null;
  port?: number;
}

/** Outcome of sending a Wake-on-LAN Magic Packet to a saved Prism Host. */
export type WakeHostResult =
  | { kind: 'sent'; macAddress: string; targets: string[] }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; error: string };

/**
 * Everything the window can ask the main process about discovering, pairing with, and managing
 * Prism Hosts.
 */
export interface HostsAPI {
  /** Public identity of this computer (device ID, name, and pinned key fingerprint). */
  localDevice: () => Promise<LocalDeviceInfo>;
  /** All Prism Hosts this computer is currently paired with. */
  savedHosts: () => Promise<SavedHost[]>;
  /** Subscribes to changes in the saved hosts list; returns the unsubscribe function. */
  onSavedHostsChange: (listener: (hosts: SavedHost[]) => void) => () => void;
  /** Prism Hosts currently discovered on the local network through mDNS. */
  discoveredHosts: () => Promise<DiscoveredHost[]>;
  /** Subscribes to live mDNS discovery updates; returns the unsubscribe function. */
  onDiscoveredHostsChange: (listener: (hosts: DiscoveredHost[]) => void) => () => void;
  /** Starts browsing the local network for Prism Hosts. */
  startDiscovery: () => Promise<void>;
  /** Stops browsing the local network for Prism Hosts. */
  stopDiscovery: () => Promise<void>;
  /** Pairs this computer with a Prism Host using a one-time code (PAKE). */
  pair: (input: PairHostInput) => Promise<PairHostResult>;
  /** Removes a paired host from this computer and closes its connection. */
  removeSavedHost: (hostId: string) => Promise<void>;
  /** Updates a saved host's optional custom hostname or port. */
  updateAddresses: (input: UpdateHostAddressesInput) => Promise<SavedHost>;
  /** Fetches live status and capabilities from a paired host. */
  getStatus: (hostId: string) => Promise<HostStatusResult>;
  /** Lists all devices paired with a host. */
  listDevices: (hostId: string) => Promise<PairedDeviceInfo[]>;
  /** Opens a single-use pairing window on a host (owner only). */
  openPairingWindow: (input: OpenPairingWindowInput) => Promise<PairingWindowInfo>;
  /** Closes an active pairing window on a host (owner only). */
  closePairingWindow: (hostId: string) => Promise<void>;
  /** Renames a paired device on a host (owner only). */
  renameDevice: (input: RenamePairedDeviceInput) => Promise<PairedDeviceInfo>;
  /** Changes a paired device's role on a host (owner only). */
  updateDeviceRole: (input: UpdatePairedDeviceRoleInput) => Promise<PairedDeviceInfo>;
  /** Revokes a paired device on a host so its key stops working at once (owner only). */
  revokeDevice: (input: RevokePairedDeviceInput) => Promise<void>;
  /** Lists folders on a host's own disks so an owner can pick the library root. */
  browseFolders: (hostId: string, folderPath: string | null) => Promise<HostFolderBrowseResult>;
  /** Sets the library root folder on a host (owner only). */
  setLibraryRoot: (input: SetHostLibraryRootInput) => Promise<SetHostLibraryRootResult>;
  /** Makes a host its library's primary while the library has none (owner only). */
  makePrimary: (hostId: string) => Promise<void>;
  /** Makes a host a mirror of a primary's library, with its own copy (owner only). */
  makeMirror: (input: MakeMirrorInput) => Promise<void>;
  /** Moves the primary to its mirror, and waits for that to take over (owner of both only). */
  movePrimary: (input: MirrorAndPrimary) => Promise<void>;
  /** Makes a mirror the primary because the old one is gone, whatever it lacks (owner only). */
  promoteMirror: (input: MirrorAndPrimary) => Promise<void>;
  /**
   * Has a mirror, or the library's old primary, follow the host the primary moved to (owner of both
   * only). The old primary becomes a mirror in the folder it has.
   */
  followPrimary: (input: MirrorAndPrimary) => Promise<void>;
  /** How a mirror's copy of the library is doing. */
  mirrorStatus: (hostId: string) => Promise<MirrorStatus>;
  /** Tells a mirror where its primary is now, after the primary's address changed (owner only). */
  updatePrimaryAddress: (input: MirrorAndPrimary) => Promise<void>;
  /** Lets a mirror apply the mass change it stopped at (owner only). */
  approveMassChange: (input: ApproveMassChangeInput) => Promise<void>;
  /** Has a mirror keep the files it replaces or deletes for so many days (owner only). */
  setKeptDays: (input: KeptDaysInput) => Promise<void>;
  /** The edits waiting on a primary host for an owner (owner only). */
  editsForOwner: (hostId: string) => Promise<EditsForOwner>;
  /** Applies a waiting edit on a primary host, or sets it aside (owner only). */
  decideEdit: (input: DecideEditInput) => Promise<void>;
  /** Sends a Wake-on-LAN Magic Packet to wake a sleeping LAN host using its saved MAC address. */
  wake: (hostId: string) => Promise<WakeHostResult>;
}

/** Shortens a `sha256:<hex>` pinned key fingerprint for scannable display. */
export function formatShortFingerprint(fingerprint: string): string {
  const hex = fingerprint.replace(/^sha256:/iu, '');
  if (hex.length <= 16) {
    return fingerprint;
  }
  return `${hex.slice(0, 8)}…${hex.slice(-8)}`;
}
