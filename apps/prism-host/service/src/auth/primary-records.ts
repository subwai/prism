import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import type { LogWriter } from '#operations/operation-log';
import { findPairedDeviceByFingerprint } from '#repositories/paired-devices';
import {
  findNewestPrimaryRecord,
  insertPrimaryRecord,
  listPrimaryRecords,
  type StoredPrimaryRecord,
} from '#repositories/primary-records';
import {
  checkPrimaryRecord,
  type ExpectedSigner,
  fingerprintsEqual,
  type LogPoint,
  MAX_PRIMARY_RECORDS,
  type PrimaryRecord,
  readSignedPrimaryRecord,
  type SignedPrimaryRecord,
} from '@prism/sync';

// A library's primary-number records, as this host keeps them. The first starts the operation
// log: it names this host as the primary, and the log's entries carry its number and epoch.

export type SentRecordCheck =
  | { kind: 'accepted'; record: PrimaryRecord; recordHash: string }
  /** Not a record for what the owner's device asks of this host; `reason` says why. */
  | { kind: 'refused'; reason: string };

/**
 * Checks the record an owner's device sent to make this host the library's first primary: signed,
 * unchanged, by that very device, and the first record of this library, naming this host.
 */
export function checkFirstPrimaryRecord(options: {
  signedRecord: unknown;
  /** The owner's device that sent it, which must be the one that signed it. */
  signer: ExpectedSigner;
  hostKey: string;
  libraryId: string;
}): SentRecordCheck {
  return requireThisHost(readSentRecord(options), {
    hostKey: options.hostKey,
    otherReason: 'Only a first primary record makes a host primary here.',
    reason: 'first-primary',
  });
}

/**
 * Checks the record an owner's device sent to this primary to move the role to another host:
 * signed, unchanged, by that very device, the next record of this library, and naming a host that
 * is paired with this one, as its mirrors are.
 */
export function checkHandoverRecord(
  db: HostDatabase,
  options: { signedRecord: unknown; signer: ExpectedSigner; hostKey: string; libraryId: string },
): SentRecordCheck {
  const sent = readNextRecord(db, options);
  if (sent.kind === 'refused') {
    return sent;
  }
  const { record } = sent;
  if (record.reason !== 'handover') {
    return { kind: 'refused', reason: 'Only a handover record moves the primary here.' };
  }
  const nextPrimary = findPairedDeviceByFingerprint(db, record.primaryHostKey);
  const isAnotherHost = !fingerprintsEqual(record.primaryHostKey, options.hostKey);
  if (!isAnotherHost || !nextPrimary || nextPrimary.revokedAtMs !== null) {
    return { kind: 'refused', reason: 'The primary record doesn’t name a mirror of this host.' };
  }
  return sent;
}

/**
 * Checks the record an owner's device sent to this mirror to make it the primary, as the old one is
 * gone: signed, unchanged, by that very device, the next record of this library, and naming this
 * host.
 */
export function checkPromotionRecord(
  db: HostDatabase,
  options: { signedRecord: unknown; signer: ExpectedSigner; hostKey: string; libraryId: string },
): SentRecordCheck {
  return requireThisHost(readNextRecord(db, options), {
    hostKey: options.hostKey,
    otherReason: 'Only a promotion record makes a mirror the primary here.',
    reason: 'emergency-promotion',
  });
}

/** Refuses `sent` unless it was made for `reason` and names this host, whose key is `hostKey`. */
function requireThisHost(
  sent: SentRecordCheck,
  {
    hostKey,
    otherReason,
    reason,
  }: {
    hostKey: string;
    /** What to answer a record made for another reason. */
    otherReason: string;
    reason: PrimaryRecord['reason'];
  },
): SentRecordCheck {
  if (sent.kind === 'refused') {
    return sent;
  }
  if (sent.record.reason !== reason) {
    return { kind: 'refused', reason: otherReason };
  }
  if (!fingerprintsEqual(sent.record.primaryHostKey, hostKey)) {
    return { kind: 'refused', reason: 'The primary record names another host.' };
  }
  return sent;
}

/** Reads a record an owner's device sent, which must also follow the newest one this host has. */
function readNextRecord(
  db: HostDatabase,
  options: { signedRecord: unknown; signer: ExpectedSigner; libraryId: string },
): SentRecordCheck {
  const sent = readSentRecord(options);
  if (sent.kind === 'refused') {
    return sent;
  }
  const { record, recordHash } = sent;
  const known = findNewestPrimaryRecord(db);
  const check = checkPrimaryRecord({
    known: known && { hash: known.recordHash, record: readKeptRecord(known) },
    received: { hash: recordHash, record },
  });
  if (check.kind !== 'newer') {
    return { kind: 'refused', reason: 'The primary record doesn’t follow the one this host has.' };
  }
  return sent;
}

/** Reads a record an owner's device sent, which that device must have signed, for this library. */
function readSentRecord(options: {
  signedRecord: unknown;
  signer: ExpectedSigner;
  libraryId: string;
}): SentRecordCheck {
  const read = readSignedPrimaryRecord({
    owners: [options.signer],
    signedRecord: options.signedRecord,
  });
  if (read.kind !== 'valid') {
    return { kind: 'refused', reason: `The primary record isn’t valid (${read.kind}).` };
  }
  if (read.record.libraryId !== options.libraryId) {
    return { kind: 'refused', reason: 'The primary record is for another library.' };
  }
  return { kind: 'accepted', record: read.record, recordHash: read.hash };
}

/** Keeps the library's first primary record; run it in the transaction that makes the host primary. */
export function keepFirstPrimaryRecord(
  db: HostDatabase,
  options: {
    recordHash: string;
    signedRecord: { recordText: string; signature: string; signerKey: string };
  },
): void {
  insertPrimaryRecord(db, {
    primaryNumber: 1,
    recordHash: options.recordHash,
    signed: options.signedRecord,
  });
}

/**
 * Who writes the operation log, by the newest primary record, or `null` if it doesn't name this
 * host, or the host has none: then the host logs nothing.
 */
export function findLogWriter(db: HostDatabase, hostKey: string): LogWriter | null {
  const record = readNewestPrimaryRecord(db);
  if (!record || !fingerprintsEqual(record.primaryHostKey, hostKey)) {
    return null;
  }
  return { epoch: record.epoch, primaryNumber: record.primaryNumber };
}

/** The newest record this host has, which says who the library's primary is, or `null`. */
export function readNewestPrimaryRecord(db: HostDatabase): PrimaryRecord | null {
  const newest = findNewestPrimaryRecord(db);
  return newest && readKeptRecord(newest);
}

/**
 * Checks the records another host sent, oldest first, and keeps those this host lacks. Returns why
 * one was refused, having kept those before it, or `null` if every one is in order.
 */
export function keepReceivedPrimaryRecords(
  db: HostDatabase,
  options: {
    libraryId: string;
    /** The library's current owners, one of whom must have signed each new record. */
    owners: readonly ExpectedSigner[];
    received: readonly SignedPrimaryRecord[];
  },
): string | null {
  let known = findNewestPrimaryRecord(db);
  const knownText = known?.signed.recordText;
  // -1 when the newest record known isn't among them, so every one is checked.
  const lastKnown = options.received.findIndex(({ recordText }) => recordText === knownText);
  for (const signed of options.received.slice(lastKnown + 1)) {
    const read = readSignedPrimaryRecord({ owners: options.owners, signedRecord: signed });
    if (read.kind === 'not-an-owner') {
      return 'It was made the primary by an owner who isn’t paired with this host. Pair that owner’s Prism with this host too, as an owner.';
    }
    if (read.kind !== 'valid') {
      return `The primary record isn’t valid (${read.kind}).`;
    }
    const { hash, record } = read;
    if (record.libraryId !== options.libraryId) {
      return 'The primary record is for another library.';
    }
    const check = checkPrimaryRecord({
      known: known && { hash: known.recordHash, record: readKeptRecord(known) },
      received: { hash, record },
    });
    if (check.kind === 'conflicting') {
      return `The primary record conflicts with the one known (${check.reason}).`;
    }
    if (check.kind === 'newer') {
      known = { primaryNumber: record.primaryNumber, recordHash: hash, signed };
      insertPrimaryRecord(db, known);
    }
  }
  return null;
}

/**
 * Where the log's `epoch` began: the entry it carries on from, or `null` if it started an empty
 * log.
 */
export function findEpochStart(db: HostDatabase, epoch: number): LogPoint | null {
  const first = listPrimaryRecords(db, MAX_PRIMARY_RECORDS)
    .map((stored) => readKeptRecord(stored))
    .find((record) => record.epoch === epoch);
  return first?.continuesAfter ?? null;
}

/** A kept record's fields. It passed its checks when it was kept, so its text is a valid record. */
function readKeptRecord(kept: StoredPrimaryRecord): PrimaryRecord {
  return JSON.parse(kept.signed.recordText) as PrimaryRecord;
}

/** Whether this host stopped being the primary because an owner moved that to another host. */
export function wasPrimary(
  db: HostDatabase,
  host: Pick<LoadedHostIdentity, 'role' | 'spkiFingerprint'>,
): boolean {
  const record = readNewestPrimaryRecord(db);
  return (
    host.role === 'read-only' &&
    record !== null &&
    !fingerprintsEqual(record.primaryHostKey, host.spkiFingerprint)
  );
}

/** Whether this host is or was the library's primary, by any record it keeps. */
export function hasEverBeenPrimary(db: HostDatabase, hostKey: string): boolean {
  return listPrimaryRecords(db, MAX_PRIMARY_RECORDS).some((kept) =>
    fingerprintsEqual(readKeptRecord(kept).primaryHostKey, hostKey),
  );
}
