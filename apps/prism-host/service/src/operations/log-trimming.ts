import { type HostDatabase, runHostTransaction } from '#database/open';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import { findOperationLogHead, saveOperationLogHead } from '#repositories/operation-log-head';
import {
  deleteOperationsThrough,
  listOperationSizesAfter,
  type OperationSize,
} from '#repositories/operations';
import { debug, errorMessage } from '@prism/shared';

const log = debug('host:operations');

/** How often a primary trims its log. */
const TRIM_INTERVAL_MS = 60 * 60 * 1000;

/** How long an entry is kept, whatever the mirrors have: 90 days. */
const OPERATION_LOG_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** How much entry text is kept, whatever the mirrors have: 1 GB, about 3.5M entries. */
const OPERATION_LOG_MAX_BYTES = 1024 ** 3;

/**
 * How many entries trimming looks at, and deletes, at a time. Each step is its own short
 * transaction, so trimming millions of entries after a mirror catches up never holds the
 * database for long.
 */
const TRIM_STEP = 1000;

/** Trims a primary's log now and once an hour. Returns how to stop. */
export function keepLogTrimmed(db: HostDatabase, nowMs: () => number): { close: () => void } {
  const trim = () => {
    try {
      const trimmed = trimOperationLog(db, { nowMs: nowMs() });
      if (trimmed > 0) {
        log('trimmed %d operation-log entries', trimmed);
      }
    } catch (error) {
      log('trimming the operation log failed: %s', errorMessage(error));
    }
  };
  trim();
  const timer = setInterval(trim, TRIM_INTERVAL_MS);
  timer.unref();
  return { close: () => clearInterval(timer) };
}

/** What the log keeps: the caps on its age and size. */
export interface LogLimits {
  maxAgeMs: number;
  maxBytes: number;
}

/**
 * Trims the operation log from its oldest entry, and returns how many it deleted. An entry goes
 * once every paired mirror has confirmed it, once it is older than the age cap, or while the log
 * is over its size cap. With no mirror yet, only the caps trim it. A mirror that falls behind what
 * is kept catches up from the primary's catalog instead.
 *
 * It reads only each entry's sequence, time and size, from the oldest, by the primary key, and
 * stops at the first entry it keeps, so it reads about as many entries as it deletes.
 */
export function trimOperationLog(
  db: HostDatabase,
  options: { limits?: LogLimits; nowMs: number },
): number {
  const limits = options.limits ?? {
    maxAgeMs: OPERATION_LOG_MAX_AGE_MS,
    maxBytes: OPERATION_LOG_MAX_BYTES,
  };
  const rules = {
    confirmedThrough: findLowestMirrorConfirmation(db) ?? 0,
    keepFromMs: options.nowMs - limits.maxAgeMs,
    maxBytes: limits.maxBytes,
  };
  let trimmed = 0;
  let afterSequence = 0;
  for (;;) {
    const head = findOperationLogHead(db);
    if (!head) {
      return trimmed;
    }
    const entries = listOperationSizesAfter(db, { afterSequence, limit: TRIM_STEP });
    const step = countEntriesToTrim(entries, { ...rules, keptBytes: head.keptBytes });
    if (step.count > 0) {
      const last = entries[step.count - 1] as OperationSize;
      runHostTransaction(db, () => {
        deleteOperationsThrough(db, last.sequence);
        saveOperationLogHead(db, { ...head, keptBytes: head.keptBytes - step.bytes });
      });
      trimmed += step.count;
      afterSequence = last.sequence;
    }
    if (step.count < entries.length || entries.length < TRIM_STEP) {
      return trimmed;
    }
  }
}

/** How many of `entries`, oldest first, go, and their size: those before the first one kept. */
function countEntriesToTrim(
  entries: readonly OperationSize[],
  rules: { confirmedThrough: number; keepFromMs: number; keptBytes: number; maxBytes: number },
): { bytes: number; count: number } {
  let bytes = 0;
  let count = 0;
  for (const entry of entries) {
    const isConfirmed = entry.sequence <= rules.confirmedThrough;
    const isTooOld = entry.recordedAtMs < rules.keepFromMs;
    const isOverSize = rules.keptBytes - bytes > rules.maxBytes;
    if (!isConfirmed && !isTooOld && !isOverSize) {
      break;
    }
    bytes += entry.sizeBytes;
    count += 1;
  }
  return { bytes, count };
}
