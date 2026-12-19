import type { HostDatabase } from '#database/open';
import { findOperationLogHead, saveOperationLogHead } from '#repositories/operation-log-head';
import { insertOperation } from '#repositories/operations';
import { encodeOperation, OPERATION_FORMAT_VERSION, type OperationChange } from '@prism/sync';

/** The primary that writes the log, as its newest primary record says. */
export interface LogWriter {
  primaryNumber: number;
  /** The log's epoch it writes in. */
  epoch: number;
}

/**
 * Adds `change` to the end of the operation log: numbered one past the last entry and linked to
 * its hash. Run it inside the transaction that also takes the change off the waiting list, so a
 * change is logged once. Throws if the entry isn't valid, such as for a path a mirror can't hold.
 */
export function appendOperation(
  db: HostDatabase,
  options: {
    change: OperationChange;
    recordedAtMs: number;
    source: 'outside' | 'prism';
    writer: LogWriter;
  },
): void {
  const head = findOperationLogHead(db);
  const sequence = (head?.lastSequence ?? 0) + 1;
  const { entryText, hash } = encodeOperation({
    change: options.change,
    epoch: options.writer.epoch,
    formatVersion: OPERATION_FORMAT_VERSION,
    previousHash: head?.lastHash ?? null,
    primaryNumber: options.writer.primaryNumber,
    recordedAtMs: options.recordedAtMs,
    sequence,
    source: options.source,
  });
  const sizeBytes = Buffer.byteLength(entryText, 'utf8');
  insertOperation(db, {
    entryHash: hash,
    entryText,
    recordedAtMs: options.recordedAtMs,
    sequence,
    sizeBytes,
  });
  saveOperationLogHead(db, {
    keptBytes: (head?.keptBytes ?? 0) + sizeBytes,
    lastHash: hash,
    lastSequence: sequence,
  });
}
