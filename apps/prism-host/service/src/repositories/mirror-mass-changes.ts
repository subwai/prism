import type { HostDatabase } from '#database/open';
import { mirrorMassChanges } from '#database/schema';
import type { MassChangeCounts } from '@prism/sync';
import { gte, lt, sum } from 'drizzle-orm';

/** Records how many files the log entry `sequence` deleted or rewrote. */
export function saveMassChange(
  db: HostDatabase,
  change: MassChangeCounts & { recordedAtMs: number; sequence: number },
): void {
  db.insert(mirrorMassChanges).values(change).run();
}

/** Adds up the files deleted and rewritten by the entries logged at `sinceMs` or later. */
export function sumMassChangesSince(db: HostDatabase, sinceMs: number): MassChangeCounts {
  const row = db
    .select({
      deletedFiles: sum(mirrorMassChanges.deletedFiles).mapWith(Number),
      rewrittenFiles: sum(mirrorMassChanges.rewrittenFiles).mapWith(Number),
    })
    .from(mirrorMassChanges)
    .where(gte(mirrorMassChanges.recordedAtMs, sinceMs))
    .get();
  return { deletedFiles: row?.deletedFiles ?? 0, rewrittenFiles: row?.rewrittenFiles ?? 0 };
}

export function deleteMassChangesBefore(db: HostDatabase, beforeMs: number): void {
  db.delete(mirrorMassChanges).where(lt(mirrorMassChanges.recordedAtMs, beforeMs)).run();
}

export function deleteAllMassChanges(db: HostDatabase): void {
  db.delete(mirrorMassChanges).run();
}
