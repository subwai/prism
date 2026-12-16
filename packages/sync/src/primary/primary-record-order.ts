import type { PrimaryRecord } from '#primary/primary-record-schema';

/** A record that passed `readSignedPrimaryRecord`, with its hash. */
export interface CheckedPrimaryRecord {
  hash: string;
  record: PrimaryRecord;
}

export type PrimaryRecordCheck =
  /** Later than the one known: keep it. If it names another host, this host stops writing. */
  | { kind: 'newer' }
  /** The record already known. */
  | { kind: 'same' }
  /** Earlier than the one known, such as from a host that missed a switch: keep the known one. */
  | { kind: 'older' }
  /**
   * The two can't both be true. Neither is chosen automatically: the host keeps the known record,
   * writes nothing new and shows an alert for an owner.
   */
  | { kind: 'conflicting'; reason: PrimaryRecordConflict };

export type PrimaryRecordConflict =
  /** It is for another library. */
  | 'other-library'
  /** Two different records carry one number. */
  | 'same-number'
  /** The next number, but it doesn't name the known record as the one before it. */
  | 'broken-link'
  /** Its epoch went down, or doesn't fit its reason. */
  | 'wrong-epoch';

/**
 * Decides what a received record means next to the newest one a host knows. Numbers only go up,
 * so a higher number is newer. When it is exactly the next number, it must also name the known
 * record and keep the epoch for a handover or raise it by one for an emergency promotion; a
 * record further ahead can only be checked not to lower the epoch, since the ones between are
 * missing.
 */
export function checkPrimaryRecord(options: {
  /** The newest record the host has kept, or `null` if it has none yet. */
  known: CheckedPrimaryRecord | null;
  received: CheckedPrimaryRecord;
}): PrimaryRecordCheck {
  const { known, received } = options;
  if (known === null) {
    return { kind: 'newer' };
  }
  if (received.record.libraryId !== known.record.libraryId) {
    return { kind: 'conflicting', reason: 'other-library' };
  }
  const knownNumber = known.record.primaryNumber;
  const receivedNumber = received.record.primaryNumber;
  if (receivedNumber < knownNumber) {
    return { kind: 'older' };
  }
  if (receivedNumber === knownNumber) {
    return received.hash === known.hash
      ? { kind: 'same' }
      : { kind: 'conflicting', reason: 'same-number' };
  }
  if (receivedNumber === knownNumber + 1) {
    return checkNextRecord({ known, received });
  }
  return received.record.epoch >= known.record.epoch
    ? { kind: 'newer' }
    : { kind: 'conflicting', reason: 'wrong-epoch' };
}

/** Checks a record numbered one past the known one against it. */
function checkNextRecord(options: {
  known: CheckedPrimaryRecord;
  received: CheckedPrimaryRecord;
}): PrimaryRecordCheck {
  const { known, received } = options;
  if (received.record.previousRecordHash !== known.hash) {
    return { kind: 'conflicting', reason: 'broken-link' };
  }
  return received.record.epoch === expectedEpoch({ known: known.record, received: received.record })
    ? { kind: 'newer' }
    : { kind: 'conflicting', reason: 'wrong-epoch' };
}

/**
 * A handover keeps the log's epoch; an emergency promotion starts the next one. A first record is
 * always number 1, so it is never the one after a known record and keeps the epoch here.
 */
function expectedEpoch(options: { known: PrimaryRecord; received: PrimaryRecord }): number {
  switch (options.received.reason) {
    case 'first-primary':
    case 'handover': {
      return options.known.epoch;
    }
    case 'emergency-promotion': {
      return options.known.epoch + 1;
    }
    // No default
  }
}
