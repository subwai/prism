import type { HostDatabase } from '#database/open';
import { encodePendingOperation, type PendingChange } from '#operations/pending-change';
import { insertPendingOperation } from '#repositories/pending-operations';

/**
 * Puts changes on the list waiting to be logged, in the order given. Run it in the transaction
 * that records the change itself, such as a note's result, so a crash can't lose one.
 */
export function addChangesToLog(
  db: HostDatabase,
  options: { changes: readonly PendingChange[]; readyAtMs: number; source: 'outside' | 'prism' },
): void {
  for (const change of options.changes) {
    insertPendingOperation(db, {
      changeJson: encodePendingOperation({ change, source: options.source }),
      readyAtMs: options.readyAtMs,
    });
  }
}
