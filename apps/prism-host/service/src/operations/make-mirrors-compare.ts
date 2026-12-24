import type { HostDatabase } from '#database/open';
import { findOperationLogHead, saveOperationLogHead } from '#repositories/operation-log-head';
import { deleteAllOperations } from '#repositories/operations';
import { findNewestPrimaryRecord } from '#repositories/primary-records';

/**
 * Has every mirror compare itself with all this primary holds at its next check, instead of
 * following the log. For when the library's files changed in a way the log can't tell, such as
 * by moving to another folder.
 *
 * It drops the log's entries, and skips a number. A mirror that asks for the entry after its last
 * one then hears that it is gone, as after a trim, and compares. Run it in a transaction.
 */
export function makeMirrorsCompare(db: HostDatabase): void {
  const head = findOperationLogHead(db);
  // Before the first entry there is no hash to name the log's end by, so the record's stands in.
  const lastHash = head?.lastHash ?? findNewestPrimaryRecord(db)?.recordHash;
  if (lastHash === undefined) {
    return;
  }
  deleteAllOperations(db);
  saveOperationLogHead(db, {
    keptBytes: 0,
    lastHash,
    lastSequence: (head?.lastSequence ?? 0) + 1,
  });
}
