import { HostAddressesSchema } from '#hosts/address-schema';
import type {
  AddFilesResult,
  DeviceRole,
  HostAddresses,
  HostRole,
  PhotoBackend,
} from '@prism/shared';
import {
  CHANGE_FORMAT_VERSION,
  type ClientCapabilities,
  DeviceRoleSchema,
  HOST_API_VERSION,
  HostRoleSchema,
  NonEmptyShortText,
  PathText,
  PortSchema,
  READABLE_NOTE_FORMATS,
  SNAPSHOT_FORMAT_VERSION,
} from '@prism/sync';
import { array, nullable, object, safeParse } from 'valibot';

/**
 * Why this computer can't edit a host's library, in words for the user, or `null` if it can: only an
 * owner's or a member's device edits, and only the library's primary host takes edits.
 */
export function hostReadOnlyReason(roles: {
  deviceRole: DeviceRole;
  hostRole: HostRole | null;
}): string | null {
  if (roles.deviceRole === 'viewer') {
    return 'This Mac can only view this library. An owner can make it a member in Library Hosts.';
  }
  if (roles.hostRole !== 'primary') {
    return 'This host shares the library for viewing. Only the library’s primary host takes edits.';
  }
  return null;
}

/** Updated network addresses and port for a paired host, sent to a running `host-worker`. */
export interface HostAddressUpdate {
  addresses: HostAddresses;
  hostId: string;
  port: number;
}

/** Another paired host that has the same library, such as a mirror of it. */
export interface OtherHost {
  addresses: HostAddresses;
  displayName: string;
  fingerprint: string;
  hostId: string;
  port: number;
}

/** Configuration sent from main to `host-worker` when opening a paired Prism Host library. */
export interface HostWorkerConfig {
  /** Remembered local, custom, and public addresses for this host. */
  addresses: HostAddresses;
  /** Local 5 GB thumbnail cache directory shared across libraries. */
  cacheDirectory: string;
  /** Path to this host library's standalone SQLite catalog file. */
  catalogFile: string;
  /** The role this computer had on the host when last seen; the worker hears of a new one. */
  deviceRole: DeviceRole;
  /** Human-readable name of the host. */
  displayName: string;
  /** Pinned SHA-256 SPKI fingerprint (`sha256:<hex>`) verified on every TLS handshake. */
  fingerprint: string;
  /** Stable identifier of the paired host. */
  hostId: string;
  /** The role the host held for the library when last seen; the worker hears of a new one. */
  hostRole: HostRole | null;
  /** Path to this computer's client TLS identity JSON file (read-only). */
  identityFile: string;
  /** Stable identifier of the library on the host. */
  libraryId: string;
  /** Display name of the library shown as the sidebar root. */
  libraryName: string;
  /** The hosts to read thumbnails and originals from while this one can't be reached. */
  otherHosts: OtherHost[];
  /** TCP port the host listens on. */
  port: number;
  /** Desktop app version advertised during protocol compatibility checks. */
  prismVersion: string;
}

const HostAddressUpdateSchema = object({
  addresses: HostAddressesSchema,
  hostId: NonEmptyShortText,
  port: PortSchema,
});

const HostAddressUpdatesSchema = array(HostAddressUpdateSchema);

const OtherHostSchema = object({
  addresses: HostAddressesSchema,
  displayName: NonEmptyShortText,
  fingerprint: NonEmptyShortText,
  hostId: NonEmptyShortText,
  port: PortSchema,
});

const HostWorkerConfigSchema = object({
  addresses: HostAddressesSchema,
  cacheDirectory: PathText,
  catalogFile: PathText,
  deviceRole: DeviceRoleSchema,
  displayName: NonEmptyShortText,
  fingerprint: NonEmptyShortText,
  hostId: NonEmptyShortText,
  hostRole: nullable(HostRoleSchema),
  identityFile: PathText,
  libraryId: NonEmptyShortText,
  libraryName: NonEmptyShortText,
  otherHosts: array(OtherHostSchema),
  port: PortSchema,
  prismVersion: NonEmptyShortText,
});

/**
 * Full RPC surface implemented by `host-worker`: the standard `PhotoBackend`, where to read an
 * original for main's `media://original/` and `media://preview/` streams, adding files the
 * person picked in main's open dialog, and the copies of pinned originals main serves.
 */
export type HostPhotoBackend = PhotoBackend & {
  /** Which host to read the original `entryId` from, or `null` if the catalog doesn't list it. */
  locateOriginal: (entryId: string) => Promise<OriginalPlace | null>;
  /**
   * Adds the photos and videos at `sourcePaths` on this computer into the folder `folderId`, to
   * upload to the primary host; says how many went in and which files it left out.
   */
  addFiles: (folderId: string, sourcePaths: string[]) => Promise<AddFilesResult>;
  /**
   * The copy this Mac keeps of the original `entryId`, if its folder is pinned and a copy is
   * here, and whether it is the version the catalog lists; `null` if there is none.
   */
  pinnedCopy: (entryId: string) => Promise<PinnedCopy | null>;
};

/** Where to read an original: a host, and the number that host's own catalog gives the entry. */
export interface OriginalPlace {
  entry: number;
  hostId: string;
  /** Whether the window can't show the file itself, so the host is asked for a converted one. */
  needsConversion: boolean;
}

/** A copy of an original this Mac keeps. */
export interface PinnedCopy {
  file: string;
  /** Whether it is the version the catalog lists. */
  isCurrent: boolean;
  /** Whether the window can't show the file itself, so the host worker converts it. */
  needsConversion: boolean;
}

/** Validates and returns a `HostWorkerConfig` sent over the parent IPC port. */
export function parseHostWorkerConfig(value: unknown): HostWorkerConfig {
  const result = safeParse(HostWorkerConfigSchema, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
  return result.output;
}

/** Validates and returns updated host addresses sent from main to a running `host-worker`. */
export function parseHostAddressUpdates(value: unknown): HostAddressUpdate[] {
  const result = safeParse(HostAddressUpdatesSchema, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
  return result.output;
}

/** Capabilities advertised by this desktop build during host compatibility checks. */
export function buildClientCapabilities(prismVersion: string): ClientCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    changeFormats: [CHANGE_FORMAT_VERSION],
    noteFormats: [...READABLE_NOTE_FORMATS],
    prismVersion,
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
  };
}
