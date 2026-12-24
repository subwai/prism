// A primary-number record travels and is stored as its exact JSON text, signed by the owner's
// device that confirmed it. Any host can pass a record on, since the owner's signature, not the
// host that sent it, is what makes it trusted. Only a library's first record can do without an
// owner: someone at the host itself may make it the primary, and the host then signs the record.

import { fingerprintsEqual, fingerprintSpkiDer } from '#auth/pinning';
import { isTextSignatureValid, signText } from '#auth/signed-text';
import type { DeviceIdentity } from '#auth/x509';
import type { ExpectedSigner } from '#notes/signed-note';
import {
  PRIMARY_RECORD_FORMAT_VERSION,
  type PrimaryRecord,
  PrimaryRecordSchema,
  READABLE_PRIMARY_RECORD_FORMATS,
} from '#primary/primary-record-schema';
import {
  Base64Field,
  parseJsonText,
  parseProtocolMessage,
  PositiveInt,
} from '#protocol/primitives';
import { createHash } from 'node:crypto';
import {
  type InferOutput,
  looseObject,
  maxLength,
  nonEmpty,
  pipe,
  safeParse,
  strictObject,
  string,
} from 'valibot';

/** The longest record text accepted, in characters; a record is a few hundred. */
const MAX_RECORD_TEXT_LENGTH = 16 * 1024;

/**
 * Put in front of the record text before signing and hashing, so neither can be mistaken for a
 * signature or hash of a note, a log entry or a TLS handshake.
 */
const RECORD_CONTEXT = 'prism-primary-record\n';

/** A primary-number record with the signature of the owner's device that confirmed it. */
export const SignedPrimaryRecordSchema = strictObject({
  /** The record, as JSON text. */
  recordText: pipe(string(), nonEmpty(), maxLength(MAX_RECORD_TEXT_LENGTH)),
  /** The signature over the record text, in base64. */
  signature: Base64Field,
  /** The signer's public key (DER SubjectPublicKeyInfo, base64). */
  signerKey: Base64Field,
});
export type SignedPrimaryRecord = InferOutput<typeof SignedPrimaryRecordSchema>;

/** Returns a record's hash, `sha256:<hex>`, from its exact text. The next record names it. */
export function hashPrimaryRecord(recordText: string): string {
  const digest = createHash('sha256')
    .update(`${RECORD_CONTEXT}${recordText}`, 'utf8')
    .digest('hex');
  return `sha256:${digest}`;
}

/** Signs a record with an owner device's paired key. Throws if the record isn't valid. */
export function signPrimaryRecord(options: {
  identity: Pick<DeviceIdentity, 'privateKeyPem' | 'publicKeyDer'>;
  record: PrimaryRecord;
}): SignedPrimaryRecord {
  const recordText = JSON.stringify(parseProtocolMessage(PrimaryRecordSchema, options.record));
  const signature = signText({
    context: RECORD_CONTEXT,
    privateKeyPem: options.identity.privateKeyPem,
    text: recordText,
  });
  return {
    recordText,
    signature,
    signerKey: Buffer.from(options.identity.publicKeyDer).toString('base64'),
  };
}

/** Who signs a record: an owner's device, or for a library's first record the host itself. */
export interface RecordSigner {
  /** The owner's device ID, or the host's own ID. */
  deviceId: string;
  identity: Pick<DeviceIdentity, 'privateKeyPem' | 'publicKeyDer'>;
}

/**
 * Signs a library's first primary record, which makes a host its primary. The signer is an
 * owner's device, or the host itself when someone at that host makes it the primary.
 */
export function signFirstPrimaryRecord(options: {
  confirmedAtMs: number;
  /** The host's public-key fingerprint. */
  hostKey: string;
  libraryId: string;
  signer: RecordSigner;
}): SignedPrimaryRecord {
  const { confirmedAtMs, hostKey, libraryId, signer } = options;
  return signPrimaryRecord({
    identity: signer.identity,
    record: {
      confirmedAtMs,
      confirmedByDeviceId: signer.deviceId,
      continuesAfter: null,
      epoch: 1,
      formatVersion: PRIMARY_RECORD_FORMAT_VERSION,
      libraryId,
      previousRecordHash: null,
      primaryHostKey: hostKey,
      primaryNumber: 1,
      reason: 'first-primary',
    },
  });
}

/** What the record that makes a mirror the primary is made from. */
export interface NextPrimaryOptions {
  confirmedAtMs: number;
  /** The last entry of the old primary's log that the mirror applied. */
  continuesAfter: PrimaryRecord['continuesAfter'];
  /** The mirror's public-key fingerprint. */
  hostKey: string;
  /** The library's newest record so far. */
  previous: SignedPrimaryRecord;
  signer: RecordSigner;
}

/**
 * Signs the record by which an owner moves the primary to a mirror. The log carries on unbroken,
 * so the mirror must have every entry, and `continuesAfter` must be the old primary's last.
 */
export function signHandoverRecord(options: NextPrimaryOptions): SignedPrimaryRecord {
  return signNextRecord(options, 'handover');
}

/**
 * Signs the record by which an owner makes a mirror the primary because the old one is gone. The
 * log goes on from what the mirror has, in a new epoch, as the old primary may have logged more.
 */
export function signPromotionRecord(options: NextPrimaryOptions): SignedPrimaryRecord {
  return signNextRecord(options, 'emergency-promotion');
}

function signNextRecord(
  options: NextPrimaryOptions,
  reason: 'emergency-promotion' | 'handover',
): SignedPrimaryRecord {
  const { confirmedAtMs, continuesAfter, hostKey, previous, signer } = options;
  const known = parseProtocolMessage(PrimaryRecordSchema, parseJsonText(previous.recordText));
  return signPrimaryRecord({
    identity: signer.identity,
    record: {
      ...known,
      confirmedAtMs,
      confirmedByDeviceId: signer.deviceId,
      continuesAfter,
      epoch: reason === 'emergency-promotion' ? known.epoch + 1 : known.epoch,
      previousRecordHash: hashPrimaryRecord(previous.recordText),
      primaryHostKey: hostKey,
      primaryNumber: known.primaryNumber + 1,
      reason,
    },
  });
}

export type ReadPrimaryRecordResult =
  | { hash: string; kind: 'valid'; record: PrimaryRecord }
  /** A record in a format this build can't read: keep the record known so far, and update. */
  | { formatVersion: number; kind: 'unknown-version' }
  | { issues: readonly string[]; kind: 'malformed' }
  /** The signing key is not a current owner's, nor the host's own on its first record. */
  | { kind: 'not-an-owner' }
  /** The signature doesn't match the record text: it was changed after signing. */
  | { kind: 'bad-signature' }
  /** The record names a different device than the owner whose key signed it. */
  | { kind: 'wrong-device'; recordDeviceId: string };

/** Only the version, read first so a newer record is reported as unknown rather than malformed. */
const FormatVersionSchema = looseObject({ formatVersion: PositiveInt });

/**
 * Checks a received record: its shape, that a current owner's pinned key signed it unchanged,
 * its format version and its fields, in that order. Never throws.
 *
 * A first record may also be signed by the very host it names. That trusts no host by itself: a
 * mirror only asks the primary whose key it was given when it was made a mirror, and any later
 * record, which could move the role elsewhere, needs an owner's signature.
 */
export function readSignedPrimaryRecord(options: {
  /** The library's current, unrevoked owners, as pinned at pairing. */
  owners: readonly ExpectedSigner[];
  signedRecord: unknown;
}): ReadPrimaryRecordResult {
  const envelope = safeParse(SignedPrimaryRecordSchema, options.signedRecord);
  if (!envelope.success) {
    return { issues: envelope.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  const { recordText, signature, signerKey } = envelope.output;

  const signerKeyDer = Buffer.from(signerKey, 'base64');
  const signerFingerprint = fingerprintSpkiDer(signerKeyDer);
  const owner = options.owners.find((candidate) =>
    fingerprintsEqual(candidate.publicKeyFingerprint, signerFingerprint),
  );
  const result = readPrimaryRecordText(recordText);
  if (owner === undefined && !isFirstRecordOfHost(result, signerFingerprint)) {
    return { kind: 'not-an-owner' };
  }
  if (
    !isTextSignatureValid({ context: RECORD_CONTEXT, signature, signerKeyDer, text: recordText })
  ) {
    return { kind: 'bad-signature' };
  }
  if (owner && result.kind === 'valid' && result.record.confirmedByDeviceId !== owner.deviceId) {
    return { kind: 'wrong-device', recordDeviceId: result.record.confirmedByDeviceId };
  }
  return result;
}

/** Whether `result` is a library's first record, naming the host with `hostKey` as the primary. */
function isFirstRecordOfHost(result: ReadPrimaryRecordResult, hostKey: string): boolean {
  return (
    result.kind === 'valid' &&
    result.record.reason === 'first-primary' &&
    fingerprintsEqual(result.record.primaryHostKey, hostKey)
  );
}

function readPrimaryRecordText(recordText: string): ReadPrimaryRecordResult {
  const value = parseJsonText(recordText);
  const version = safeParse(FormatVersionSchema, value);
  if (!version.success) {
    return { issues: version.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  const { formatVersion } = version.output;
  if (!READABLE_PRIMARY_RECORD_FORMATS.includes(formatVersion)) {
    return { formatVersion, kind: 'unknown-version' };
  }
  const record = safeParse(PrimaryRecordSchema, value);
  if (!record.success) {
    return { issues: record.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  return { hash: hashPrimaryRecord(recordText), kind: 'valid', record: record.output };
}
