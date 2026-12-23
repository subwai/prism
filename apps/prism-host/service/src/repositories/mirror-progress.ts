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
}

export function findMirrorProgress(db: HostDatabase): MirrorProgress {
  const row = db.select().from(mirrorProgress).where(eq(mirrorProgress.id, PROGRESS_ID)).get();
  if (!row) {
    return { approvedThroughSequence: 0, lastApplied: null };
  }
  const { approvedThroughSequence, lastEpoch, lastHash, lastSequence } = row;
  const lastApplied =
    lastEpoch === null || lastHash === null || lastSequence === null
      ? null
      : { epoch: lastEpoch, hash: lastHash, sequence: lastSequence };
  return { approvedThroughSequence, lastApplied };
}

export function saveLastAppliedEntry(db: HostDatabase, entry: AppliedLogPoint): void {
  const row = { lastEpoch: entry.epoch, lastHash: entry.hash, lastSequence: entry.sequence };
  db.insert(mirrorProgress)
    .values({ ...row, id: PROGRESS_ID })
    .onConflictDoUpdate({ set: row, target: mirrorProgress.id })
    .run();
}

export function saveApprovedThroughSequence(db: HostDatabase, sequence: number): void {
  const row = { approvedThroughSequence: sequence };
  db.insert(mirrorProgress)
    .values({ ...row, id: PROGRESS_ID })
    .onConflictDoUpdate({ set: row, target: mirrorProgress.id })
    .run();
}
