import type { HostDatabase } from '#database/open';
import { mirrorProgress } from '#database/schema';
import type { AppliedLogPoint } from '@prism/sync';
import { eq } from 'drizzle-orm';

const PROGRESS_ID = 1;

/** How far this mirror has followed the primary's operation log. */
export interface MirrorProgress {
  /** The last log entry applied, or `null` before the first. */
  lastApplied: AppliedLogPoint | null;
  /** Entries up to this one have an owner's go-ahead for a mass change; 0 for none. */
  approvedThroughSequence: number;
  /** When the mirror last compared itself with all the primary holds, or `null` if it has to. */
  comparedAtMs: number | null;
  /** When the mirror last had every entry of the primary's log, or `null` before the first time. */
  caughtUpAtMs: number | null;
}

export function findMirrorProgress(db: HostDatabase): MirrorProgress {
  const row = db.select().from(mirrorProgress).where(eq(mirrorProgress.id, PROGRESS_ID)).get();
  if (!row) {
    return {
      approvedThroughSequence: 0,
      caughtUpAtMs: null,
      comparedAtMs: null,
      lastApplied: null,
    };
  }
  const { lastEpoch, lastHash, lastSequence, ...rest } = row;
  const lastApplied =
    lastEpoch === null || lastHash === null || lastSequence === null
      ? null
      : { epoch: lastEpoch, hash: lastHash, sequence: lastSequence };
  const { approvedThroughSequence, caughtUpAtMs, comparedAtMs } = rest;
  return { approvedThroughSequence, caughtUpAtMs, comparedAtMs, lastApplied };
}

export function saveLastAppliedEntry(db: HostDatabase, entry: AppliedLogPoint): void {
  saveColumns(db, lastEntryColumns(entry));
}

export function saveApprovedThroughSequence(db: HostDatabase, sequence: number): void {
  saveColumns(db, { approvedThroughSequence: sequence });
}

export function saveCaughtUpTime(db: HostDatabase, caughtUpAtMs: number): void {
  saveColumns(db, { caughtUpAtMs });
}

/** Records that the mirror has to compare itself with all the primary holds. */
export function forgetComparison(db: HostDatabase): void {
  saveColumns(db, { comparedAtMs: null });
}

/**
 * Records a comparison with all the primary holds. The mirror follows the log from `logEnd`, its
 * newest entry then, or from the log's start for `null`.
 */
export function saveComparison(
  db: HostDatabase,
  comparison: { comparedAtMs: number; logEnd: AppliedLogPoint | null },
): void {
  const { comparedAtMs, logEnd } = comparison;
  saveColumns(db, { ...lastEntryColumns(logEnd), comparedAtMs });
}

function lastEntryColumns(entry: AppliedLogPoint | null) {
  return {
    lastEpoch: entry?.epoch ?? null,
    lastHash: entry?.hash ?? null,
    lastSequence: entry?.sequence ?? null,
  };
}

function saveColumns(db: HostDatabase, columns: Partial<typeof mirrorProgress.$inferInsert>): void {
  db.insert(mirrorProgress)
    .values({ ...columns, id: PROGRESS_ID })
    .onConflictDoUpdate({ set: columns, target: mirrorProgress.id })
    .run();
}

export function deleteMirrorProgress(db: HostDatabase): void {
  db.delete(mirrorProgress).run();
}
