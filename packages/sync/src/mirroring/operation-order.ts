import type { OperationEntry } from '#operations/operation-schema';

/** The last operation-log entry a mirror applied. */
export interface AppliedLogPoint {
  epoch: number;
  /** The entry's hash, from `readOperation`. */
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
   * A new epoch began before the mirror's last entry: the promoted mirror lacked the entries
   * after `forkedAfterSequence`, which this mirror applied. The mirror stops and shows the
   * entries the new primary never had, for an owner to settle; it never undoes them itself.
   */
  | { forkedAfterSequence: number; kind: 'forked' };

/**
 * Checks where a pulled entry falls against the last one a mirror applied. Entries are applied
 * one at a time in an unbroken run, each naming the hash of the one before it, so a missing,
 * changed or foreign entry is caught before it touches a file.
 *
 * A new epoch's first entry names the last entry the promoted mirror had. When that is exactly
 * this mirror's last entry, it is simply the next one; the caller still checks that a signed
 * primary-number record starts that epoch.
 */
export function checkNextOperation(options: {
  entry: Pick<OperationEntry, 'epoch' | 'previousHash' | 'sequence'>;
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
  if (entry.sequence <= lastApplied.sequence) {
    return entry.epoch === lastApplied.epoch
      ? { kind: 'already-applied' }
      : { forkedAfterSequence: entry.sequence - 1, kind: 'forked' };
  }
  if (entry.sequence > lastApplied.sequence + 1) {
    return { kind: 'waiting-for-earlier', missingFrom: lastApplied.sequence + 1 };
  }
  return entry.previousHash === lastApplied.hash ? { kind: 'next' } : { kind: 'broken-chain' };
}
