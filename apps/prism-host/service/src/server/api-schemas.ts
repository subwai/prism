import { checkWindowsSegment, DeviceRoleSchema, NameSchema, PairedDeviceSchema } from '@prism/sync';
import {
  array,
  boolean,
  check,
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  nullable,
  number,
  object,
  optional,
  pipe,
  safeInteger,
  startsWith,
  string,
} from 'valibot';

/** Minimum and maximum pairing window duration (30 seconds to 30 minutes). */
const MIN_PAIRING_WINDOW_TTL_MS = 30_000;
const MAX_PAIRING_WINDOW_TTL_MS = 30 * 60_000;
const MAX_SHORT_TEXT = 512;
const MAX_PATH_TEXT = 32_768;
const MAX_PRIMARY_ORIGINS = 8;

const NonEmptyShortText = pipe(string(), nonEmpty(), maxLength(MAX_SHORT_TEXT));
const PathText = pipe(string(), nonEmpty(), maxLength(MAX_PATH_TEXT));
const NonNegativeInt = pipe(number(), safeInteger(), minValue(0));
const PositiveInt = pipe(number(), safeInteger(), minValue(1));
const PairingTtlSchema = pipe(
  number(),
  safeInteger(),
  minValue(MIN_PAIRING_WINDOW_TTL_MS),
  maxValue(MAX_PAIRING_WINDOW_TTL_MS),
);

/** Host-management routes complementing `@prism/sync`'s `HOST_API_PATHS`. */
export const HOST_MANAGEMENT_PATHS = {
  devices: '/api/v1/devices',
  /** `GET`: how this mirror is doing. `POST`, owner-only: makes this host a mirror. */
  libraryMirror: '/api/v1/library/mirror',
  /** Owner-only: lets a mirror apply a mass delete or rewrite it stopped at. */
  libraryMirrorApproval: '/api/v1/library/mirror/approval',
  /** Owner-only: has a mirror, or the old primary, follow the host that is the primary now. */
  libraryMirrorPrimary: '/api/v1/library/mirror/primary',
  /** Owner-only: gives a mirror the addresses its primary may answer at now. */
  libraryMirrorPrimaryAddress: '/api/v1/library/mirror/primary-address',
  /**
   * Owner-only: makes this host the library's primary, the one host that writes into it. It is
   * either the library's first, or a mirror whose primary is gone.
   */
  libraryPrimary: '/api/v1/library/primary',
  /** Owner-only: has this primary stop, for the mirror a signed record names to take over. */
  libraryPrimaryMove: '/api/v1/library/primary/move',
  libraryRoot: '/api/v1/library/root',
  pairingWindow: '/api/v1/pairing/window',
} as const;

/** Builds the route path for renaming a paired device. */
export function deviceNamePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}/name`;
}

/** Builds the route path for changing a paired device's role. */
export function deviceRolePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}/role`;
}

/** Builds the route path for revoking a paired device. */
export function deviceRevokePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}/revoke`;
}

export const OpenPairingWindowRequestSchema = object({
  role: DeviceRoleSchema,
  ttlMs: optional(PairingTtlSchema),
});

export const OpenPairingWindowResponseSchema = object({
  code: NonEmptyShortText,
  expiresAtMs: NonNegativeInt,
  maxAttempts: PositiveInt,
  role: DeviceRoleSchema,
});

export const ClosePairingWindowResponseSchema = object({
  closed: boolean(),
});

export const ListDevicesResponseSchema = object({
  devices: array(PairedDeviceSchema),
});

export const RenameDeviceRequestSchema = object({
  name: NonEmptyShortText,
});

export const UpdateDeviceRoleRequestSchema = object({
  role: DeviceRoleSchema,
});

export const DeviceResponseSchema = object({
  device: PairedDeviceSchema,
});

export const LibraryRootResponseSchema = object({
  libraryId: nullable(NonEmptyShortText),
  libraryRootPath: nullable(PathText),
});

export const SetLibraryRootRequestSchema = object({
  path: PathText,
});

const OriginSchema = pipe(NonEmptyShortText, startsWith('https://'));
/** Where the primary may answer, `https://host:port`, in the order to try. */
const PrimaryOriginsSchema = pipe(array(OriginSchema), nonEmpty(), maxLength(MAX_PRIMARY_ORIGINS));

export const MakeMirrorRequestSchema = object({
  /** The one-time code from the primary's pairing window. */
  code: NonEmptyShortText,
  /** What to call the folder for the copy, a name Windows can hold too. */
  folderName: pipe(
    NameSchema,
    check((name) => checkWindowsSegment(name).length === 0, 'Folder name isn’t valid on Windows.'),
  ),
  /** The folder on this host to make the copy's folder in. */
  location: PathText,
  /** The primary's public-key fingerprint, `sha256:<hex>`. */
  primaryKey: NonEmptyShortText,
  primaryOrigins: PrimaryOriginsSchema,
});

/** What someone at the host itself gives: the primary's address as typed, and no key. */
export const MakeMirrorAtHostRequestSchema = object({
  /** The one-time code from the primary's pairing window. */
  code: NonEmptyShortText,
  /** The folder on this host to make the copy's folder in. */
  location: PathText,
  /** `https://host:port`. */
  primaryOrigin: OriginSchema,
});
export type MakeMirrorAtHostRequest = InferOutput<typeof MakeMirrorAtHostRequestSchema>;

export const FollowPrimaryRequestSchema = object({
  /** The one-time code from the new primary's pairing window. */
  code: NonEmptyShortText,
  /** The new primary's public-key fingerprint, `sha256:<hex>`. */
  primaryKey: NonEmptyShortText,
  primaryOrigins: PrimaryOriginsSchema,
});
export type FollowPrimaryRequest = InferOutput<typeof FollowPrimaryRequestSchema>;

export const PrimaryAddressAtHostRequestSchema = object({ primaryOrigin: OriginSchema });

export const ApproveMassChangeRequestSchema = object({
  /** The mirror status's `approvableThroughSequence`. */
  throughSequence: NonNegativeInt,
});

export const PrimaryAddressRequestSchema = object({ primaryOrigins: PrimaryOriginsSchema });

/** What stopped a mirror. */
const MirrorProblemSchema = object({
  /** For a mass change, what to approve it with; `null` for any other problem. */
  approvableThroughSequence: nullable(NonNegativeInt),
  /** Whether nothing answers at the primary's address, so that it may have a new one. */
  isPrimaryUnreachable: boolean(),
  /** What is wrong and what to do about it, to show as it is. */
  message: string(),
});

export const MirrorStatusSchema = object({
  /** When the mirror last had every change the primary had made, or `null` before the first time. */
  caughtUpAtMs: nullable(NonNegativeInt),
  /** The library paths of a few of the missing files. */
  firstMissingFiles: array(PathText),
  /** Whether the mirror knows which files it lacks; until then `missingFiles` isn't all of them. */
  hasCompared: boolean(),
  /** The last entry of the primary's log this mirror applied, or `null` before the first. */
  lastApplied: nullable(object({ hash: NonEmptyShortText, sequence: PositiveInt })),
  /** How many files are still to be copied from the primary. */
  missingFiles: NonNegativeInt,
  /** The public-key fingerprint of the host it copies, which may not be the primary any more. */
  primaryKey: nullable(NonEmptyShortText),
  /** What stopped the mirror, or `null` if nothing did. */
  problem: nullable(MirrorProblemSchema),
});
export type MirrorStatus = InferOutput<typeof MirrorStatusSchema>;
