import { KEPT_DAYS_CHOICES } from '@prism/shared';
import {
  checkWindowsSegment,
  DeviceRoleSchema,
  NameSchema,
  NonEmptyShortText,
  NonNegativeInt,
  PathText,
} from '@prism/sync';
import {
  array,
  boolean,
  check,
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  number,
  object,
  optional,
  picklist,
  pipe,
  safeInteger,
  startsWith,
} from 'valibot';

/** Minimum and maximum pairing window duration (30 seconds to 30 minutes). */
const MIN_PAIRING_WINDOW_TTL_MS = 30_000;
const MAX_PAIRING_WINDOW_TTL_MS = 30 * 60_000;
const MAX_PRIMARY_ORIGINS = 8;

const PairingTtlSchema = pipe(
  number(),
  safeInteger(),
  minValue(MIN_PAIRING_WINDOW_TTL_MS),
  maxValue(MAX_PAIRING_WINDOW_TTL_MS),
);

export const OpenPairingWindowRequestSchema = object({
  role: DeviceRoleSchema,
  ttlMs: optional(PairingTtlSchema),
});

export const ClosePairingWindowResponseSchema = object({
  closed: boolean(),
});

export const RenameDeviceRequestSchema = object({
  name: NonEmptyShortText,
});

export const UpdateDeviceRoleRequestSchema = object({
  role: DeviceRoleSchema,
});

export const SetLibraryRootRequestSchema = object({
  path: PathText,
});

/**
 * Whether the folder chosen for a mirror is itself a copy of the library, made by hand, which an
 * owner confirmed the mirror may change. Unless the request says so, the mirror makes a new folder.
 */
const IsExistingCopySchema = optional(boolean(), false);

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
  isExistingCopy: IsExistingCopySchema,
  /** The folder on this host to make the copy's folder in, or the copy itself. */
  location: PathText,
  /** The primary's public-key fingerprint, `sha256:<hex>`. */
  primaryKey: NonEmptyShortText,
  primaryOrigins: PrimaryOriginsSchema,
});

/** What someone at the host itself gives: the primary's address as typed, and no key. */
export const MakeMirrorAtHostRequestSchema = object({
  /** The one-time code from the primary's pairing window. */
  code: NonEmptyShortText,
  isExistingCopy: IsExistingCopySchema,
  /** The folder on this host to make the copy's folder in, or the copy itself. */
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

export const KeptDaysRequestSchema = object({ keptDays: picklist(KEPT_DAYS_CHOICES) });

export const PrimaryAddressRequestSchema = object({ primaryOrigins: PrimaryOriginsSchema });
