import { checkPromotionRecord } from '#auth/primary-records';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { describeMirrorProblem, type MirrorProblem } from '#mirror/mirror-problem';
import { turnIntoPrimary } from '#mirror/take-over/take-over';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { insertPrimaryRecord } from '#repositories/primary-records';
import type { ExpectedSigner, SignedPrimaryRecord } from '@prism/sync';

export type PromoteMirrorResult =
  | { kind: 'promoted' }
  /** The record doesn't make this mirror the primary. */
  | { kind: 'bad-record'; reason: string }
  /** The mirror can still reach its primary, or isn't fit to take over. */
  | { kind: 'refused'; reason: string };

/**
 * Makes this mirror the library's primary although the old one never handed over, by a record an
 * owner signed after seeing what the mirror lacks. Only a mirror that can't reach its primary takes
 * one, since otherwise the primary can be moved with nothing lost.
 *
 * The mirror still knows where the old primary was, to tell it should it come back; see
 * `tellOldPrimary`.
 */
export function promoteMirror(
  db: HostDatabase,
  options: {
    hostKey: string;
    libraryId: string;
    /** What stopped the mirror's last check. */
    problem: MirrorProblem | null;
    signedRecord: SignedPrimaryRecord;
    /** The owner's device that sent the record. */
    signer: ExpectedSigner;
  },
): PromoteMirrorResult {
  const { problem, signedRecord } = options;
  if (problem?.kind !== 'unreachable') {
    const reason = problem
      ? describeMirrorProblem(problem)
      : 'This mirror still reaches its primary, so the primary can be moved here instead.';
    return { kind: 'refused', reason };
  }
  const check = checkPromotionRecord(db, options);
  if (check.kind === 'refused') {
    return { kind: 'bad-record', reason: check.reason };
  }
  const { lastApplied } = findMirrorProgress(db);
  if (lastApplied?.hash !== check.record.continuesAfter?.hash) {
    return { kind: 'refused', reason: 'The mirror has got further since. Try again.' };
  }
  runHostTransaction(db, () => {
    insertPrimaryRecord(db, {
      primaryNumber: check.record.primaryNumber,
      recordHash: check.recordHash,
      signed: signedRecord,
    });
    turnIntoPrimary(db, lastApplied);
  });
  return { kind: 'promoted' };
}
