import { findLogWriter } from '#auth/primary-records';
import { type HostDatabase, runHostTransaction } from '#database/open';
import type { ContentSources, LibraryFiles } from '#operations/content-hashes';
import { describeChange } from '#operations/describe-change';
import { trimOperationLog } from '#operations/log-trimming';
import { appendOperation } from '#operations/operation-log';
import { decodePendingOperation, type PendingChange } from '#operations/pending-change';
import { deleteFileContents, moveFileContents } from '#repositories/file-contents';
import {
  deletePendingOperation,
  findEarliestPendingReadyAt,
  findNextReadyPendingOperation,
  type StoredPendingOperation,
} from '#repositories/pending-operations';
import { debug, errorMessage, RepeatingRun } from '@prism/shared';
import { ProtocolValidationError } from '@prism/sync';

const log = debug('host:operations');

// Logs the changes a primary made to its library, oldest first, one at a time, in the
// background:
//
// 1. Take the oldest change waiting to be logged, once it is ready.
// 2. Find the content hashes its entry names, reading a file whole only when it was added or
//    written and wasn't read already; see `describe-change.ts`.
// 3. In one transaction, add the entry to the log, keep what was kept of moved files at their new
//    paths, and take the change off the waiting list.
//
// Logging runs apart from the note applier, which only writes the waiting change in its result's
// transaction, so reading a large video's hash never holds up the next note.

/** How often the log is trimmed, and a change that couldn't be logged is tried again. */
const LOOK_AGAIN_MS = 60 * 60 * 1000;

/** How soon a change that failed for a reason other than its own is tried again. */
const RETRY_AFTER_FAILURE_MS = 60 * 1000;

/** What the logger works with. */
export interface OperationLoggerOptions {
  db: HostDatabase;
  /** This host's public-key fingerprint, which the newest primary record must name. */
  hostKey: string;
  /** The library whose files it hashes, through its scheduler. */
  library: LibraryFiles;
  nowMs: () => number;
}

/** Logs a primary's changes; see the top of this file. */
export class OperationLogger {
  readonly #options: OperationLoggerOptions;
  readonly #run: RepeatingRun;
  readonly #lookAgainTimer: NodeJS.Timeout;
  #retryTimer: NodeJS.Timeout | null = null;
  #lastTrimMs = Number.NEGATIVE_INFINITY;

  constructor(options: OperationLoggerOptions) {
    this.#options = options;
    this.#run = new RepeatingRun(
      (signal) => this.#logWhileReady(signal),
      (error) => {
        log('logging changes failed: %s', errorMessage(error));
        this.#retryIn(RETRY_AFTER_FAILURE_MS);
      },
    );
    this.#lookAgainTimer = setInterval(() => this.wake(), LOOK_AGAIN_MS);
    // A host that is stopping doesn't wait for the next look.
    this.#lookAgainTimer.unref();
    this.wake();
  }

  /** Looks for changes to log: call it whenever one may be waiting. */
  wake(): void {
    this.#run.ask();
  }

  /** Resolves once nothing is being logged; for tests. */
  async whenIdle(): Promise<void> {
    await this.#run.underWay;
  }

  /** Stops logging, ending a file read under way at once. Waiting changes stay for the next start. */
  async close(): Promise<void> {
    clearInterval(this.#lookAgainTimer);
    if (this.#retryTimer) {
      clearTimeout(this.#retryTimer);
    }
    this.#run.close();
    await this.whenIdle().catch(() => null);
  }

  async #logWhileReady(signal: AbortSignal): Promise<void> {
    const { db, hostKey, library, nowMs } = this.#options;
    this.#trimNowAndThen();
    const sources: ContentSources = { db, library, signal };
    while (!signal.aborted) {
      const writer = findLogWriter(db, hostKey);
      if (!writer) {
        return;
      }
      const now = nowMs();
      const pending = findNextReadyPendingOperation(db, now);
      if (!pending) {
        const nextReadyAtMs = findEarliestPendingReadyAt(db);
        if (nextReadyAtMs !== null) {
          this.#retryIn(Math.max(1, nextReadyAtMs - now));
        }
        return;
      }
      const { change, source } = decodePendingOperation(pending.changeJson);
      const described = await describeChange(sources, change);
      signal.throwIfAborted();
      this.#logOrDrop(pending, () => {
        if (described) {
          appendOperation(db, { change: described, recordedAtMs: nowMs(), source, writer });
        }
        keepContentsInStep(db, change);
      });
    }
  }

  /**
   * Logs a change and takes it off the waiting list, in one transaction. A change the log can't
   * hold, such as one with a path a mirror couldn't name, is dropped with a line in the log rather
   * than stopping every change after it.
   */
  #logOrDrop(pending: StoredPendingOperation, writeEntry: () => void): void {
    const { db } = this.#options;
    try {
      runHostTransaction(db, () => {
        writeEntry();
        deletePendingOperation(db, pending.id);
      });
    } catch (error) {
      if (!(error instanceof ProtocolValidationError)) {
        throw error;
      }
      log('dropped a change the operation log can’t hold: %s', errorMessage(error));
      deletePendingOperation(db, pending.id);
    }
  }

  /** Trims the log at the start of a run, at most once an hour. */
  #trimNowAndThen(): void {
    const nowMs = this.#options.nowMs();
    if (nowMs - this.#lastTrimMs < LOOK_AGAIN_MS) {
      return;
    }
    this.#lastTrimMs = nowMs;
    const trimmed = trimOperationLog(this.#options.db, { nowMs });
    if (trimmed > 0) {
      log('trimmed %d operation-log entries', trimmed);
    }
  }

  #retryIn(delayMs: number): void {
    if (this.#retryTimer) {
      clearTimeout(this.#retryTimer);
    }
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      this.wake();
    }, delayMs);
    this.#retryTimer.unref();
  }
}

/** Keeps what was read of moved files at their new paths, so a later change finds it. */
function keepContentsInStep(db: HostDatabase, change: PendingChange): void {
  switch (change.kind) {
    case 'moved': {
      moveFileContents(db, { from: change.fromPath, to: change.toPath });
      break;
    }
    case 'trashed': {
      moveFileContents(db, { from: change.fromPath, to: change.trashPath });
      break;
    }
    case 'deleted': {
      deleteFileContents(db, change.path);
      break;
    }
    case 'file-added':
    case 'folder-added':
    case 'file-written': {
      break;
    }
    default: {
      change satisfies never;
    }
  }
}
