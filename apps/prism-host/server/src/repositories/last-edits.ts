import type { HostDatabase } from '#database/open';
import { lastEdits } from '#database/schema';
import { isAtOrInside, movedPath } from '#repositories/library-paths';
import type { ClockStamp } from '@prism/sync';
import { and, eq } from 'drizzle-orm';

/** One edited value: which file or folder, and which of its values. */
export interface EditedValue {
  path: string;
  /** `rating`, `name`, or `keyword:` and the keyword in lower case. */
  value: string;
}

/** The clock of the last note applied to `edited`, or `null` if none was. By the primary key. */
export function findLastEdit(db: HostDatabase, edited: EditedValue): ClockStamp | null {
  const row = db
    .select()
    .from(lastEdits)
    .where(and(eq(lastEdits.path, edited.path), eq(lastEdits.value, edited.value)))
    .get();
  if (!row) {
    return null;
  }
  return {
    clock: { counter: row.clockCounter, wallTimeMs: row.clockWallTimeMs },
    deviceId: row.deviceId,
  };
}

/** Records `stamp` as the clock of the last note applied to `edited`. */
export function saveLastEdit(db: HostDatabase, edited: EditedValue, stamp: ClockStamp): void {
  const row = {
    clockCounter: stamp.clock.counter,
    clockWallTimeMs: stamp.clock.wallTimeMs,
    deviceId: stamp.deviceId,
    path: edited.path,
    value: edited.value,
  };
  db.insert(lastEdits)
    .values(row)
    .onConflictDoUpdate({ set: row, target: [lastEdits.path, lastEdits.value] })
    .run();
}

/**
 * Moves the clocks kept of `from`, and of everything inside it, to its new path `to`, through the
 * primary key's range.
 */
export function moveLastEdits(db: HostDatabase, move: { from: string; to: string }): void {
  db.update(lastEdits)
    .set({ path: movedPath(lastEdits.path, move) })
    .where(isAtOrInside(lastEdits.path, move.from))
    .run();
}
