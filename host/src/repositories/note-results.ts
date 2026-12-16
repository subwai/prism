import type { HostDatabase } from '#database/open';
import { noteResults } from '#database/schema';
import type { NoteResult } from '@prism/sync';
import { and, asc, eq, gt, lte } from 'drizzle-orm';

/** Keeps a note's result until its device has it. */
export function insertNoteResult(
  db: HostDatabase,
  stored: { deviceId: string; result: NoteResult },
): void {
  db.insert(noteResults)
    .values({
      deviceId: stored.deviceId,
      resultJson: JSON.stringify(stored.result),
      sequence: stored.result.sequence,
    })
    .onConflictDoNothing()
    .run();
}

/** Up to `limit` of the device's results after `afterSequence`, in order, by the primary key. */
export function listNoteResultsAfter(
  db: HostDatabase,
  query: { deviceId: string; afterSequence: number; limit: number },
): NoteResult[] {
  return db
    .select({ resultJson: noteResults.resultJson })
    .from(noteResults)
    .where(
      and(eq(noteResults.deviceId, query.deviceId), gt(noteResults.sequence, query.afterSequence)),
    )
    .orderBy(asc(noteResults.sequence))
    .limit(query.limit)
    .all()
    .map((row) => JSON.parse(row.resultJson) as NoteResult);
}

/** Forgets the device's results up to `throughSequence`, which it says it has. */
export function deleteNoteResultsThrough(
  db: HostDatabase,
  device: { deviceId: string; throughSequence: number },
): void {
  db.delete(noteResults)
    .where(
      and(
        eq(noteResults.deviceId, device.deviceId),
        lte(noteResults.sequence, device.throughSequence),
      ),
    )
    .run();
}
