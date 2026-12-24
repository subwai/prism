import {
  checkHandoverRecord,
  keepReceivedPrimaryRecords,
  readNewestPrimaryRecord,
} from '#auth/primary-records';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { updateHostRole } from '#repositories/host-identity';
import { listDevicesWithNotes } from '#repositories/notes';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { listActiveOwners } from '#repositories/paired-devices';
import { findEarliestPendingReadyAt } from '#repositories/pending-operations';
import { insertPrimaryRecord } from '#repositories/primary-records';
import { listUnfinishedFilings } from '#repositories/unfinished-filings';
import {
  type ExpectedSigner,
  fingerprintsEqual,
  type PrimaryRecord,
  type SignedPrimaryRecord,
} from '@prism/sync';

export type StepDownResult =
  | { kind: 'stepped-down' }
  /** The record doesn't move the primary from this host to one of its mirrors. */
  | { kind: 'bad-record'; reason: string }
  /** The next primary would lack a change; the owner can try again once it has it. */
  | { kind: 'too-early'; reason: string };

/**
 * Stops this host being the library's primary, by a record an owner signed that names the mirror
 * to take over. It is the one step that decides the move: from here on this host never writes into
 * its library, even after a restart, and the mirror takes over once it reads the record.
 *
 * An owner's device signs the record from what the mirror says it has: every file, up to a certain
 * log entry. So if that is this log's last entry, and nothing waits to be written or logged, the
 * mirror has everything. All of it is checked and recorded with no wait in between, so no edit can
 * slip in.
 */
export function stepDown(
  db: HostDatabase,
  options: {
    hostKey: string;
    libraryId: string;
    /** How many changes made outside Prism wait to be logged, which only the memory holds. */
    outsideChangesWaiting: number;
    signedRecord: SignedPrimaryRecord;
    /** The owner's device that sent the record. */
    signer: ExpectedSigner;
  },
): StepDownResult {
  const check = checkHandoverRecord(db, options);
  if (check.kind === 'refused') {
    return { kind: 'bad-record', reason: check.reason };
  }
  if (options.outsideChangesWaiting > 0 || hasUnloggedChanges(db)) {
    const reason = 'This host is still working through changes to the library. Try again soon.';
    return { kind: 'too-early', reason };
  }
  if (!isLogEnd(db, check.record.continuesAfter)) {
    const reason = 'The mirror doesn’t have the newest changes yet. Try again in a minute.';
    return { kind: 'too-early', reason };
  }
  runHostTransaction(db, () => {
    insertPrimaryRecord(db, {
      primaryNumber: check.record.primaryNumber,
      recordHash: check.recordHash,
      signed: options.signedRecord,
    });
    updateHostRole(db, 'read-only');
  });
  return { kind: 'stepped-down' };
}

/**
 * Keeps the owners' signed records another host sent, and stops this primary being one if they name
 * another host: an owner promoted a mirror while this host was gone. What only this host has stays
 * in its folder. Returns why a record was refused, or `null`.
 */
export function stepDownIfReplaced(
  db: HostDatabase,
  options: { hostKey: string; libraryId: string; received: readonly SignedPrimaryRecord[] },
): string | null {
  const { hostKey, libraryId, received } = options;
  return runHostTransaction(db, () => {
    const owners = listActiveOwners(db);
    const refusal = keepReceivedPrimaryRecords(db, { libraryId, owners, received });
    const newest = readNewestPrimaryRecord(db);
    if (newest && !fingerprintsEqual(newest.primaryHostKey, hostKey)) {
      updateHostRole(db, 'read-only');
    }
    return refusal;
  });
}

/** Whether an edit or upload waits to be written into the library, or a change to be logged. */
function hasUnloggedChanges(db: HostDatabase): boolean {
  return (
    listDevicesWithNotes(db).length > 0 ||
    listUnfinishedFilings(db).length > 0 ||
    findEarliestPendingReadyAt(db) !== null
  );
}

function isLogEnd(db: HostDatabase, point: PrimaryRecord['continuesAfter']): boolean {
  const head = findOperationLogHead(db);
  return head?.lastSequence === point?.sequence && head?.lastHash === point?.hash;
}
