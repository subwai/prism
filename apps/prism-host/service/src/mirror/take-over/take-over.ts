import { readNewestPrimaryRecord } from '#auth/primary-records';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { updateHostRole } from '#repositories/host-identity';
import { deleteAllMassChanges } from '#repositories/mirror-mass-changes';
import { deleteMirrorProgress, findMirrorProgress } from '#repositories/mirror-progress';
import { deleteMirrorSource } from '#repositories/mirror-source';
import { countMissingFiles, deleteAllMissingFiles } from '#repositories/missing-files';
import { deleteOperationLogHead, saveOperationLogHead } from '#repositories/operation-log-head';
import { deleteAllOperations } from '#repositories/operations';
import { deleteAllPendingOperations } from '#repositories/pending-operations';
import { type AppliedLogPoint, fingerprintsEqual } from '@prism/sync';

/**
 * Makes this mirror the library's primary if the newest primary record names it and it has all the
 * old primary had. Returns whether it did; the host then has to open its library again. The old
 * primary kept that record as it stopped, so the two never write at the same time.
 */
export function takeOverIfNamed(db: HostDatabase, hostKey: string): boolean {
  const record = readNewestPrimaryRecord(db);
  if (!record || !fingerprintsEqual(record.primaryHostKey, hostKey)) {
    return false;
  }
  const { lastApplied } = findMirrorProgress(db);
  const hasEveryChange = lastApplied?.hash === record.continuesAfter?.hash;
  if (!hasEveryChange || countMissingFiles(db) > 0) {
    return false;
  }
  runHostTransaction(db, () => {
    turnIntoPrimary(db, lastApplied);
    deleteMirrorSource(db);
  });
  return true;
}

/**
 * Gives this mirror the primary's role, with a log that carries on after `lastApplied`. Run it in
 * the transaction that also settles what becomes of the old primary.
 */
export function turnIntoPrimary(db: HostDatabase, lastApplied: AppliedLogPoint | null): void {
  startLogAfter(db, lastApplied);
  deleteAllMassChanges(db);
  deleteAllMissingFiles(db);
  deleteMirrorProgress(db);
  updateHostRole(db, 'primary');
}

/**
 * Has this host's operation log carry on after `lastEntry`, the old primary's last, so mirrors can
 * follow it as one log. Drops what is left of a log of its own from when it was primary before.
 */
function startLogAfter(db: HostDatabase, lastEntry: AppliedLogPoint | null): void {
  deleteAllOperations(db);
  deleteAllPendingOperations(db);
  if (lastEntry) {
    const { hash, sequence } = lastEntry;
    saveOperationLogHead(db, { keptBytes: 0, lastHash: hash, lastSequence: sequence });
  } else {
    deleteOperationLogHead(db);
  }
}
