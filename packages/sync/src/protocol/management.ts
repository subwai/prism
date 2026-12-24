import { PairedDeviceSchema } from '#protocol/host';
import { NonEmptyShortText, NonNegativeInt, PathText, PositiveInt } from '#protocol/primitives';
import { DeviceRoleSchema } from '#protocol/versions';
import {
  array,
  boolean,
  type InferOutput,
  maxLength,
  nullable,
  object,
  pipe,
  string,
} from 'valibot';

// The Host API's routes for managing a host: its devices, its library and its place among the
// library's hosts. The host answers them and Prism calls them, so both take the paths and the
// answers' shapes from here.

/** The paths of the management routes; see `HOST_API_PATHS` for those every client uses. */
export const HOST_MANAGEMENT_PATHS = {
  devices: '/api/v1/devices',
  /** `GET`: how this mirror is doing. `POST`, owner-only: makes this host a mirror. */
  libraryMirror: '/api/v1/library/mirror',
  /** Owner-only: lets a mirror apply a mass delete or rewrite it stopped at. */
  libraryMirrorApproval: '/api/v1/library/mirror/approval',
  /** Owner-only: how long a mirror keeps the files it replaces or deletes. */
  libraryMirrorKeptDays: '/api/v1/library/mirror/kept-days',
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

/** The path that renames a paired device. */
export function deviceNamePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}/name`;
}

/** The path that changes a paired device's role. */
export function deviceRolePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}/role`;
}

/** The path that revokes a paired device. */
export function deviceRevokePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}/revoke`;
}

/** The most devices one host lists. */
const MAX_PAIRED_DEVICES = 1024;

export const OpenPairingWindowResponseSchema = object({
  code: NonEmptyShortText,
  expiresAtMs: NonNegativeInt,
  maxAttempts: PositiveInt,
  role: DeviceRoleSchema,
});

export const ListDevicesResponseSchema = object({
  devices: pipe(array(PairedDeviceSchema), maxLength(MAX_PAIRED_DEVICES)),
});

export const DeviceResponseSchema = object({ device: PairedDeviceSchema });

export const LibraryRootResponseSchema = object({
  libraryId: nullable(NonEmptyShortText),
  libraryRootPath: nullable(PathText),
});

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
  /** How many days the mirror keeps a file it replaced or deleted. */
  keptDays: PositiveInt,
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
