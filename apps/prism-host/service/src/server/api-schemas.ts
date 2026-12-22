import { DeviceRoleSchema, PairedDeviceSchema } from '@prism/sync';
import {
  array,
  boolean,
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
  string,
} from 'valibot';

/** Minimum and maximum pairing window duration (30 seconds to 30 minutes). */
const MIN_PAIRING_WINDOW_TTL_MS = 30_000;
const MAX_PAIRING_WINDOW_TTL_MS = 30 * 60_000;
const MAX_SHORT_TEXT = 512;
const MAX_PATH_TEXT = 32_768;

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
  /** Owner-only: makes this host the library's primary, the one host that writes into it. */
  libraryPrimary: '/api/v1/library/primary',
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
