// A primary-number record says which host is a library's primary, the one host that writes its
// files. An owner's device signs each one, or the host itself its library's first when someone at
// that host makes it the primary. The number only ever goes up, and every host keeps the
// newest it has seen: a host that finds a newer record naming another host stops writing, so an
// old primary that comes back after a switch can never write again.

import { FINGERPRINT_PREFIX } from '#auth/pinning';
import { OperationHashSchema } from '#operations/operation-schema';
import { NonEmptyShortText, NonNegativeInt, PositiveInt } from '#protocol/primitives';
import {
  check,
  type InferOutput,
  literal,
  nullable,
  picklist,
  pipe,
  regex,
  strictObject,
  string,
} from 'valibot';

/** The record format this build writes. */
export const PRIMARY_RECORD_FORMAT_VERSION = 1;

/** Every record format this build can read. A host stops at any other and asks to be updated. */
export const READABLE_PRIMARY_RECORD_FORMATS: readonly number[] = [PRIMARY_RECORD_FORMAT_VERSION];

/** A record's hash, `sha256:<hex>`, as `hashPrimaryRecord` makes it. */
export const PrimaryRecordHashSchema = pipe(
  string(),
  regex(/^sha256:[0-9a-f]{64}$/u, 'Record hash must look like "sha256:<64 hex digits>".'),
);

/** A host's public-key fingerprint, as pinned at pairing. */
const HostFingerprintSchema = pipe(
  string(),
  regex(
    new RegExp(`^${FINGERPRINT_PREFIX}[0-9a-f]{64}$`, 'u'),
    'Host key must be a "sha256:<64 hex digits>" fingerprint.',
  ),
);

/**
 * Why the primary changed:
 * - `first-primary`: an owner, or someone at the host, made it the library's first primary;
 * - `handover`: an owner moved the role to a mirror that had pulled everything, so the operation
 *   log carries on unbroken;
 * - `emergency-promotion`: the primary was dead, and an owner promoted a mirror that may lack its
 *   last operations, after confirming the list by typing it out. The log's epoch goes up.
 */
export const PRIMARY_CHANGE_REASONS = ['first-primary', 'handover', 'emergency-promotion'] as const;
export type PrimaryChangeReason = (typeof PRIMARY_CHANGE_REASONS)[number];

/** The operation-log entry the new primary's log carries on from. */
const LogPointSchema = strictObject({
  hash: OperationHashSchema,
  sequence: PositiveInt,
});
export type LogPoint = InferOutput<typeof LogPointSchema>;

const RecordFieldsSchema = strictObject({
  /** When the owner confirmed it, in their device's wall-clock milliseconds since 1970. */
  confirmedAtMs: NonNegativeInt,
  /** The owner's device that confirmed and signed it, or the host's own ID if it signed it. */
  confirmedByDeviceId: NonEmptyShortText,
  /**
   * The last log entry before the new primary's first, or `null` when the log has none yet.
   * After an emergency promotion it is where the promoted mirror was, so a mirror that got
   * further can tell which operations the new primary never had.
   */
  continuesAfter: nullable(LogPointSchema),
  /** The operation-log epoch the new primary writes in. */
  epoch: PositiveInt,
  formatVersion: literal(PRIMARY_RECORD_FORMAT_VERSION),
  /** The library, by the ID in its library ID file. */
  libraryId: NonEmptyShortText,
  /** The hash of the record numbered one less, or `null` for number 1. */
  previousRecordHash: nullable(PrimaryRecordHashSchema),
  /** The new primary host, by its public-key fingerprint. */
  primaryHostKey: HostFingerprintSchema,
  /** 1 for the first primary, and one more at each change. */
  primaryNumber: PositiveInt,
  reason: picklist(PRIMARY_CHANGE_REASONS),
});

/** Only a first record has no record before it, and it starts the log afresh at epoch 1. */
function fitsItsReason(record: InferOutput<typeof RecordFieldsSchema>): boolean {
  const isFirst = record.reason === 'first-primary';
  if (
    isFirst !== (record.primaryNumber === 1) ||
    isFirst !== (record.previousRecordHash === null)
  ) {
    return false;
  }
  return !isFirst || (record.epoch === 1 && record.continuesAfter === null);
}

/** One primary-number record. */
export const PrimaryRecordSchema = pipe(
  RecordFieldsSchema,
  check(fitsItsReason, "A primary record's number, link and epoch must fit its reason."),
);
export type PrimaryRecord = InferOutput<typeof PrimaryRecordSchema>;
