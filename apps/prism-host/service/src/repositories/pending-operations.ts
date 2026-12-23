import type { HostDatabase } from '#database/open';
import { pendingOperations } from '#database/schema';
import { asc, count, eq, lte, min } from 'drizzle-orm';

/** A change still to be logged, as `operations/pending-change.ts` wrote it. */
export interface StoredPendingOperation {
  id: number;
  changeJson: string;
  readyAtMs: number;
}

export function insertPendingOperation(
  db: HostDatabase,
  pending: Omit<StoredPendingOperation, 'id'>,
): void {
  db.insert(pendingOperations).values(pending).run();
}

/** The earliest ready change (`readyAtMs <= nowMs`), ordered by ready time then insertion order. */
export function findNextReadyPendingOperation(
  db: HostDatabase,
  nowMs: number,
): StoredPendingOperation | null {
  const row = db
    .select({
      changeJson: pendingOperations.changeJson,
      id: pendingOperations.id,
      readyAtMs: pendingOperations.readyAtMs,
    })
    .from(pendingOperations)
    .where(lte(pendingOperations.readyAtMs, nowMs))
    .orderBy(asc(pendingOperations.readyAtMs), asc(pendingOperations.id))
    .limit(1)
    .get();
  return row ?? null;
}

/** Earliest `readyAtMs` among waiting changes, or `null` when the table is empty. */
export function findEarliestPendingReadyAt(db: HostDatabase): number | null {
  const row = db
    .select({ readyAtMs: min(pendingOperations.readyAtMs) })
    .from(pendingOperations)
    .get();
  return row?.readyAtMs ?? null;
}

export function deletePendingOperation(db: HostDatabase, id: number): void {
  db.delete(pendingOperations).where(eq(pendingOperations.id, id)).run();
}

/** How many changes wait to be logged; for tests. */
export function countPendingOperations(db: HostDatabase): number {
  return db.select({ count: count() }).from(pendingOperations).get()?.count ?? 0;
}

export function deleteAllPendingOperations(db: HostDatabase): void {
  db.delete(pendingOperations).run();
}
