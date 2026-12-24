import { findLogWriter } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import { findOperationLogHead, saveOperationLogHead } from '#repositories/operation-log-head';
import { insertOperation } from '#repositories/operations';
import { debug, errorMessage } from '@prism/shared';
import {
  encodeOperation,
  OPERATION_FORMAT_VERSION,
  type OperationChange,
  type OperationEntry,
  ProtocolValidationError,
} from '@prism/sync';

const log = debug('host:operations');

/** The primary that writes the log, as its newest primary record says. */
export interface LogWriter {
  primaryNumber: number;
  /** The log's epoch it writes in. */
  epoch: number;
}

/**
 * Adds `changes` to the end of the operation log, in order, each numbered one past the entry before.
 * Run it in the transaction that records the changes themselves, such as a note's result, so a crash
 * keeps both or neither. Only the library's primary logs; any other host's changes are left out.
 */
export function logChanges(
  db: HostDatabase,
  options: {
    changes: readonly OperationChange[];
    /** This host's public-key fingerprint, which the newest primary record must name. */
    hostKey: string;
    nowMs: number;
    /** `prism` for changes Prism made; `outside` for those the watcher found. */
    source: OperationEntry['source'];
  },
): void {
  const { changes, hostKey, nowMs, source } = options;
  const writer = changes.length > 0 ? findLogWriter(db, hostKey) : null;
  if (!writer) {
    return;
  }
  let head = findOperationLogHead(db);
  for (const change of changes) {
    const sequence = (head?.lastSequence ?? 0) + 1;
    const encoded = encodeIfValid({
      change,
      epoch: writer.epoch,
      formatVersion: OPERATION_FORMAT_VERSION,
      primaryNumber: writer.primaryNumber,
      recordedAtMs: nowMs,
      sequence,
      source,
    });
    if (encoded) {
      const { entryText, hash } = encoded;
      const sizeBytes = Buffer.byteLength(entryText, 'utf8');
      insertOperation(db, { entryText, recordedAtMs: nowMs, sequence, sizeBytes });
      const keptBytes = (head?.keptBytes ?? 0) + sizeBytes;
      head = { keptBytes, lastHash: hash, lastSequence: sequence };
    }
  }
  if (head) {
    saveOperationLogHead(db, head);
  }
}

/**
 * The entry's text and hash, or `null` for one the log can't hold, such as for a path that a mirror
 * couldn't name. Leaving that one out is better than failing the edit that made it.
 */
function encodeIfValid(entry: OperationEntry): ReturnType<typeof encodeOperation> | null {
  try {
    return encodeOperation(entry);
  } catch (error) {
    if (!(error instanceof ProtocolValidationError)) {
      throw error;
    }
    log('left out a change the operation log can’t hold: %s', errorMessage(error));
    return null;
  }
}
