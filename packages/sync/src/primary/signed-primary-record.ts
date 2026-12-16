// A primary-number record travels and is stored as its exact JSON text, signed by the owner's
// device that confirmed it. Any host can pass a record on, since the owner's signature, not the
// host that sent it, is what makes it trusted.

import { fingerprintsEqual, fingerprintSpkiDer } from '#auth/pinning';
import { isTextSignatureValid, signText } from '#auth/signed-text';
import type { DeviceIdentity } from '#auth/x509';
import type { ExpectedSigner } from '#notes/signed-note';
import {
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

export type ReadPrimaryRecordResult =
  | { hash: string; kind: 'valid'; record: PrimaryRecord }
  /** A record in a format this build can't read: keep the record known so far, and update. */
  | { formatVersion: number; kind: 'unknown-version' }
  | { issues: readonly string[]; kind: 'malformed' }
  /** The signing key is not a current owner's. */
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
  if (owner === undefined) {
    return { kind: 'not-an-owner' };
  }
  if (
    !isTextSignatureValid({ context: RECORD_CONTEXT, signature, signerKeyDer, text: recordText })
  ) {
    return { kind: 'bad-signature' };
  }

  const result = readPrimaryRecordText(recordText);
  if (result.kind === 'valid' && result.record.confirmedByDeviceId !== owner.deviceId) {
    return { kind: 'wrong-device', recordDeviceId: result.record.confirmedByDeviceId };
  }
  return result;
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
