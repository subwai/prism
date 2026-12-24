import { Base64Field, NonEmptyShortText, NonNegativeInt, PathText } from '#protocol/primitives';
import { DeviceRoleSchema, HostCapabilitiesSchema, HostRoleSchema } from '#protocol/versions';
import { MacAddressSchema } from '#protocol/wake-on-lan';
import {
  array,
  boolean,
  type InferOutput,
  maxLength,
  nullable,
  object,
  optional,
  pipe,
} from 'valibot';

/** The most folders a host lists in answer to one request to browse its disk. */
export const MAX_BROWSE_ENTRIES = 16_384;

/** How long to wait for what has a host connect to its primary, which may be far away or offline. */
export const REACH_PRIMARY_TIMEOUT_MS = 60 * 1000;
/** How long to wait for a new library folder, which a primary first checks for every file. */
export const CHANGE_FOLDER_TIMEOUT_MS = 30 * 60 * 1000;

export const DiskSpaceSchema = object({
  freeBytes: NonNegativeInt,
  totalBytes: NonNegativeInt,
});
export type DiskSpace = InferOutput<typeof DiskSpaceSchema>;

export const HostStatusSchema = object({
  capabilities: HostCapabilitiesSchema,
  catalogEpoch: nullable(NonEmptyShortText),
  diskSpace: nullable(DiskSpaceSchema),
  hostId: NonEmptyShortText,
  /** Primary LAN hardware MAC address (`xx:xx:xx:xx:xx:xx`) for Wake-on-LAN, if known. */
  lanMacAddress: optional(nullable(MacAddressSchema)),
  latestChangeNumber: NonNegativeInt,
  libraryId: nullable(NonEmptyShortText),
  libraryOnline: boolean(),
  name: NonEmptyShortText,
  pairedDeviceCount: NonNegativeInt,
  pairingOpen: boolean(),
  /** Public IP or hostname learned by the host (for example via UPnP), if known. */
  publicAddress: nullable(NonEmptyShortText),
  role: HostRoleSchema,
});
export type HostStatus = InferOutput<typeof HostStatusSchema>;

export const PairingStartRequestSchema = object({
  /** Base64-encoded CPace/PAKE ephemeral message from the client. */
  clientPakeMessageBase64: Base64Field,
  /** Base64-encoded DER SubjectPublicKeyInfo of the client's pinned identity key. */
  clientPublicKeyDerBase64: Base64Field,
  deviceId: NonEmptyShortText,
  deviceName: NonEmptyShortText,
});
export type PairingStartRequest = InferOutput<typeof PairingStartRequestSchema>;

export const PairingStartResponseSchema = object({
  /** Base64-encoded key-confirmation MAC proving the host holds the code and TLS key. */
  hostConfirmMacBase64: Base64Field,
  hostFingerprint: NonEmptyShortText,
  hostId: NonEmptyShortText,
  hostName: NonEmptyShortText,
  /** Base64-encoded CPace/PAKE ephemeral message from the host. */
  hostPakeMessageBase64: Base64Field,
  sessionId: NonEmptyShortText,
});
export type PairingStartResponse = InferOutput<typeof PairingStartResponseSchema>;

export const PairingFinishRequestSchema = object({
  /** Base64-encoded key-confirmation MAC proving the client verified the host and holds the code. */
  clientConfirmMacBase64: Base64Field,
  sessionId: NonEmptyShortText,
});
export type PairingFinishRequest = InferOutput<typeof PairingFinishRequestSchema>;

export const PairingFinishResponseSchema = object({
  capabilities: HostCapabilitiesSchema,
  hostFingerprint: NonEmptyShortText,
  hostId: NonEmptyShortText,
  hostName: NonEmptyShortText,
  /** Base64-encoded DER SubjectPublicKeyInfo of the host's pinned identity key. */
  hostPublicKeyDerBase64: Base64Field,
  /** Primary LAN hardware MAC address (`xx:xx:xx:xx:xx:xx`) for Wake-on-LAN, if known. */
  lanMacAddress: optional(nullable(MacAddressSchema)),
  role: DeviceRoleSchema,
});
export type PairingFinishResponse = InferOutput<typeof PairingFinishResponseSchema>;

export const PairedDeviceSchema = object({
  deviceId: NonEmptyShortText,
  lastSeenMs: nullable(NonNegativeInt),
  name: NonEmptyShortText,
  pairedAtMs: NonNegativeInt,
  publicKeyFingerprint: NonEmptyShortText,
  revokedAtMs: nullable(NonNegativeInt),
  role: DeviceRoleSchema,
});
export type PairedDevice = InferOutput<typeof PairedDeviceSchema>;

export const HostFolderBrowseRequestSchema = object({
  /** Absolute folder path on the host disk, or `null` to list drives / root mount points. */
  path: nullable(PathText),
});
export type HostFolderBrowseRequest = InferOutput<typeof HostFolderBrowseRequestSchema>;

export const HostDiskEntrySchema = object({
  hasSubfolders: boolean(),
  /** Whether it is a whole disk. Left out for a folder, and by older hosts. */
  isDrive: optional(boolean()),
  name: NonEmptyShortText,
  path: PathText,
  readable: boolean(),
});
export type HostDiskEntry = InferOutput<typeof HostDiskEntrySchema>;

const HostDiskEntriesSchema = pipe(array(HostDiskEntrySchema), maxLength(MAX_BROWSE_ENTRIES));

export const HostFolderBrowseResponseSchema = object({
  currentPath: nullable(PathText),
  entries: HostDiskEntriesSchema,
  parentPath: nullable(PathText),
});
export type HostFolderBrowseResponse = InferOutput<typeof HostFolderBrowseResponseSchema>;
