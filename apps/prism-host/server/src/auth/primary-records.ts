import type { HostDatabase } from '#database/open';
import type { LogWriter } from '#operations/operation-log';
import { findNewestPrimaryRecord, insertPrimaryRecord } from '#repositories/primary-records';
import {
  type ExpectedSigner,
  fingerprintsEqual,
  type PrimaryRecord,
  readSignedPrimaryRecord,
} from '@prism/sync';

// A library's primary-number records, as this host keeps them. The first starts the operation
// log: it names this host as the primary, and the log's entries carry its number and epoch.

export type FirstRecordCheck =
  | { kind: 'accepted'; record: PrimaryRecord; recordHash: string }
  /** Not a record that makes this host the library's first primary; `reason` says why. */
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
}): FirstRecordCheck {
  const read = readSignedPrimaryRecord({
    owners: [options.signer],
    signedRecord: options.signedRecord,
  });
  if (read.kind !== 'valid') {
    return { kind: 'refused', reason: `The primary record isn’t valid (${read.kind}).` };
  }
  const { record } = read;
  if (record.reason !== 'first-primary') {
    return { kind: 'refused', reason: 'Only a first primary record makes a host primary here.' };
  }
  if (record.libraryId !== options.libraryId) {
    return { kind: 'refused', reason: 'The primary record is for another library.' };
  }
  if (!fingerprintsEqual(record.primaryHostKey, options.hostKey)) {
    return { kind: 'refused', reason: 'The primary record names another host.' };
  }
  return { kind: 'accepted', record, recordHash: read.hash };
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
  const newest = findNewestPrimaryRecord(db);
  if (!newest) {
    return null;
  }
  // It passed its checks when it was kept, so its text is a valid record.
  const record = JSON.parse(newest.signed.recordText) as PrimaryRecord;
  if (!fingerprintsEqual(record.primaryHostKey, hostKey)) {
    return null;
  }
  return { epoch: record.epoch, primaryNumber: record.primaryNumber };
}
