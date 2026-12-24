import { findEpochStart, readNewestPrimaryRecord } from '#auth/primary-records';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { applyToLibrary, updateMissingFiles } from '#mirror/changes/apply-change';
import type { Mirror } from '#mirror/mirror';
import { isMirrorFolder } from '#mirror/mirror-folder';
import type { MirrorProblem } from '#mirror/mirror-problem';
import {
  deleteAllMassChanges,
  deleteMassChangesBefore,
  saveMassChange,
  sumMassChangesSince,
} from '#repositories/mirror-mass-changes';
import {
  findMirrorProgress,
  saveApprovedThroughSequence,
  saveLastAppliedEntry,
} from '#repositories/mirror-progress';
import {
  type AppliedLogPoint,
  checkMassChange,
  checkNextOperation,
  countMassChangeFiles,
  MASS_CHANGE_WINDOW_MS,
  OPERATION_API_PATHS,
  type OperationEntry,
  OperationPageResponseSchema,
  readOperation,
  type SyncTransportClient,
} from '@prism/sync';

/**
 * The log alone can't bring the mirror up to date: the primary has dropped entries it lacks, moved
 * a folder it never had, or never had entries this mirror applied. It has to compare itself with
 * all the primary holds.
 */
export interface OutOfStep {
  kind: 'out-of-step';
}

/**
 * Applies the entries of the primary's log after the last one this mirror applied, in order.
 * Returns `null` once it has them all, or the problem that stopped it before one.
 */
export async function followLog(
  mirror: Mirror,
  options: { client: SyncTransportClient; signal: AbortSignal },
): Promise<MirrorProblem | OutOfStep | null> {
  if (hasEntriesPrimaryLacks(mirror.db)) {
    return { kind: 'out-of-step' };
  }
  for (;;) {
    const lastSequence = findMirrorProgress(mirror.db).lastApplied?.sequence ?? 0;
    // oxlint-disable-next-line no-await-in-loop -- each page starts where the last one ended
    const { body: page } = await options.client.requestJson({
      body: { afterSequence: lastSequence },
      method: 'POST',
      path: OPERATION_API_PATHS.operations,
      schema: OperationPageResponseSchema,
      signal: options.signal,
    });
    if (page.kind === 'trimmed') {
      return { kind: 'out-of-step' };
    }
    if (page.lastSequence < lastSequence) {
      return { kind: 'broken-log' };
    }
    if (page.entries.length === 0) {
      return null;
    }
    for (const entryText of page.entries) {
      options.signal.throwIfAborted();
      // oxlint-disable-next-line no-await-in-loop -- each entry builds on the one before
      const problem = await applyEntry(mirror, {
        ...options,
        entryText,
        newestSequence: page.lastSequence,
      });
      if (problem) {
        return problem;
      }
    }
  }
}

/**
 * Whether this mirror applied entries that the primary never had: an owner promoted another mirror
 * that hadn't got as far when the old primary was lost.
 */
function hasEntriesPrimaryLacks(db: HostDatabase): boolean {
  const { lastApplied } = findMirrorProgress(db);
  const epoch = readNewestPrimaryRecord(db)?.epoch ?? 0;
  if (lastApplied === null || epoch <= lastApplied.epoch) {
    return false;
  }
  const nextEpochStart = findEpochStart(db, lastApplied.epoch + 1);
  return (nextEpochStart?.sequence ?? 0) < lastApplied.sequence;
}

/**
 * Lets the mirror apply a mass change: an owner confirmed the entries up to `throughSequence`,
 * and the count starts again after them.
 */
export function approveMassChange(db: HostDatabase, throughSequence: number): void {
  runHostTransaction(db, () => {
    saveApprovedThroughSequence(db, throughSequence);
    deleteAllMassChanges(db);
  });
}

async function applyEntry(
  mirror: Mirror,
  options: {
    client: SyncTransportClient;
    entryText: string;
    /** The newest entry the primary has, which an owner's go-ahead for a mass change covers. */
    newestSequence: number;
    signal: AbortSignal;
  },
): Promise<MirrorProblem | OutOfStep | null> {
  const { db } = mirror;
  const { client, entryText, newestSequence, signal } = options;
  const read = readOperation(entryText);
  if (read.kind !== 'valid') {
    return { kind: read.kind === 'unknown-version' ? 'needs-update' : 'broken-log' };
  }
  const { entry, hash } = read;
  const { approvedThroughSequence, lastApplied } = findMirrorProgress(db);
  const isApproved = entry.sequence <= approvedThroughSequence;
  const problem =
    checkOrder(db, entry, lastApplied) ??
    (isApproved ? null : findMassChange(db, entry, newestSequence));
  if (problem) {
    return problem;
  }

  const update = await applyToLibrary(mirror, { change: entry.change, client, signal });
  if (update.kind === 'unknown-folder') {
    return { kind: 'out-of-step' };
  }
  // Without this, a disk unplugged just now would have every delete and move look done.
  if (!(await isMirrorFolder(mirror.folder, mirror.identity))) {
    return { kind: 'folder-missing' };
  }
  runHostTransaction(db, () => {
    updateMissingFiles(db, update, entry.sequence);
    if (!isApproved) {
      recordMassChange(db, entry);
    }
    saveLastAppliedEntry(db, { epoch: entry.epoch, hash, sequence: entry.sequence });
  });
  return null;
}

/** Checks that `entry` is the one right after the last applied. */
function checkOrder(
  db: HostDatabase,
  entry: OperationEntry,
  lastApplied: AppliedLogPoint | null,
): MirrorProblem | null {
  const isLaterEpoch = lastApplied !== null && entry.epoch > lastApplied.epoch;
  const check = checkNextOperation({
    entry,
    entryEpochStartsAfter: isLaterEpoch ? findEpochStart(db, entry.epoch) : null,
    lastApplied,
  });
  switch (check.kind) {
    case 'next': {
      return null;
    }
    // The mirror asks for the entries right after its last, so any other order is wrong. A log that
    // forked before that was already found by `hasEntriesPrimaryLacks`.
    case 'already-applied':
    case 'broken-chain':
    case 'forked':
    case 'older-epoch':
    case 'waiting-for-earlier': {
      return { kind: 'broken-log' };
    }
    // No default
  }
}

/** Whether `entry` would take the mirror past the files a day may delete or rewrite. */
function findMassChange(
  db: HostDatabase,
  entry: OperationEntry,
  newestSequence: number,
): MirrorProblem | null {
  const recentCounts = sumMassChangesSince(db, entry.recordedAtMs - MASS_CHANGE_WINDOW_MS);
  const check = checkMassChange({ entry, recentCounts });
  switch (check.kind) {
    case 'go-ahead': {
      return null;
    }
    case 'pause': {
      return { fileCount: check.fileCount, kind: check.reason, throughSequence: newestSequence };
    }
    // No default
  }
}

function recordMassChange(db: HostDatabase, entry: OperationEntry): void {
  const counts = countMassChangeFiles(entry);
  if (counts.deletedFiles === 0 && counts.rewrittenFiles === 0) {
    return;
  }
  const { recordedAtMs, sequence } = entry;
  deleteMassChangesBefore(db, recordedAtMs - MASS_CHANGE_WINDOW_MS);
  saveMassChange(db, { ...counts, recordedAtMs, sequence });
}
