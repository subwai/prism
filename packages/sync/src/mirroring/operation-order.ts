import type { OperationEntry } from '#operations/operation-schema';

/** The last operation-log entry a mirror applied. */
export interface AppliedLogPoint {
  epoch: number;
  /** The entry's hash, from `readOperation`. */
  hash: string;
  sequence: number;
}

/** A log entry by its place and hash, as a primary record's `continuesAfter` names one. */
export interface LogPoint {
  hash: string;
  sequence: number;
}

export type NextOperationCheck =
  /** The entry that comes next: apply it. */
  | { kind: 'next' }
  /** Applied before: an entry sent again. Drop it. */
  | { kind: 'already-applied' }
  /** Earlier entries haven't arrived yet: pull from `missingFrom` first, and apply nothing past it. */
  | { kind: 'waiting-for-earlier'; missingFrom: number }
  /**
   * It names a different entry before it than the one the mirror applied: the logs differ.
   * The mirror stops and shows an alert; it never applies it.
   */
  | { kind: 'broken-chain' }
  /**
   * It is from an epoch an emergency promotion has ended, such as from a demoted primary that
   * came back. The mirror refuses it.
   */
  | { kind: 'older-epoch' }
  /**
   * The entry's epoch began before the mirror's last entry: the promoted mirror lacked the
   * entries after `forkedAfterSequence`, which this mirror applied. The mirror stops and shows the
   * entries the new primary never had, for an owner to settle; it never undoes them itself.
   */
  | { forkedAfterSequence: number; kind: 'forked' };

/**
 * Checks where a pulled entry falls against the last one a mirror applied. Entries are applied
 * one at a time in an unbroken run, each naming the hash of the one before it, so a missing,
 * changed or foreign entry is caught before it touches a file.
 *
 * An entry from a later epoch is judged by where that epoch began, not by its own number: a
 * mirror asks for the entries after its last one, so after a fork it is sent the new epoch's
 * entries that come after its own last number, and only the epoch's start shows that the two
 * logs parted earlier.
 */
export function checkNextOperation(options: {
  entry: Pick<OperationEntry, 'epoch' | 'previousHash' | 'sequence'>;
  /**
   * Where the entry's epoch began: the `continuesAfter` of the signed primary record that started
   * it, or `null` if it started an empty log. Read only when the entry's epoch is later than the
   * mirror's.
   */
  entryEpochStartsAfter: LogPoint | null;
  /** The last entry the mirror applied, or `null` if its log is empty. */
  lastApplied: AppliedLogPoint | null;
}): NextOperationCheck {
  const { entry, lastApplied } = options;
  if (lastApplied === null) {
    return entry.sequence === 1
      ? { kind: 'next' }
      : { kind: 'waiting-for-earlier', missingFrom: 1 };
  }
  if (entry.epoch < lastApplied.epoch) {
    return { kind: 'older-epoch' };
  }
  if (entry.epoch === lastApplied.epoch) {
    return checkFollowingEntry({ entry, lastApplied });
  }
  return checkEntryOfLaterEpoch({
    entry,
    epochStartsAfter: options.entryEpochStartsAfter,
    lastApplied,
  });
}

/** Checks an entry against the mirror's last one, when the log has run on unbroken between them. */
function checkFollowingEntry(options: {
  entry: Pick<OperationEntry, 'previousHash' | 'sequence'>;
  lastApplied: LogPoint;
}): NextOperationCheck {
  const { entry, lastApplied } = options;
  if (entry.sequence <= lastApplied.sequence) {
    return { kind: 'already-applied' };
  }
  if (entry.sequence > lastApplied.sequence + 1) {
    return { kind: 'waiting-for-earlier', missingFrom: lastApplied.sequence + 1 };
  }
  return entry.previousHash === lastApplied.hash ? { kind: 'next' } : { kind: 'broken-chain' };
}

/**
 * Checks an entry whose epoch began after the mirror's last epoch, by where that epoch began:
 * - at the mirror's last entry: the log runs on unbroken, so the entry is checked as usual;
 * - after it: the mirror still lacks old entries up to the start, which come first;
 * - before it: the logs parted at the start, and the mirror holds entries the new one lacks.
 */
function checkEntryOfLaterEpoch(options: {
  entry: Pick<OperationEntry, 'previousHash' | 'sequence'>;
  epochStartsAfter: LogPoint | null;
  lastApplied: LogPoint;
}): NextOperationCheck {
  const { entry, lastApplied } = options;
  const start = options.epochStartsAfter ?? { hash: null, sequence: 0 };
  if (start.sequence < lastApplied.sequence) {
    return { forkedAfterSequence: start.sequence, kind: 'forked' };
  }
  if (start.sequence > lastApplied.sequence) {
    return { kind: 'waiting-for-earlier', missingFrom: lastApplied.sequence + 1 };
  }
  if (start.hash !== lastApplied.hash || entry.sequence <= start.sequence) {
    return { kind: 'broken-chain' };
  }
  return checkFollowingEntry({ entry, lastApplied });
}
