import type { HostDatabase } from '#database/open';
import { pendingOperations } from '#database/schema';
import { asc, eq, sql } from 'drizzle-orm';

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

/** The oldest change still to be logged, by the primary key, or `null` if none is. */
export function findOldestPendingOperation(db: HostDatabase): StoredPendingOperation | null {
  const row = db
    .select({
      changeJson: pendingOperations.changeJson,
      id: pendingOperations.id,
      readyAtMs: pendingOperations.readyAtMs,
    })
    .from(pendingOperations)
    .orderBy(asc(pendingOperations.id))
    .limit(1)
    .get();
  return row ?? null;
}

export function deletePendingOperation(db: HostDatabase, id: number): void {
  db.delete(pendingOperations).where(eq(pendingOperations.id, id)).run();
}

/** How many changes wait to be logged; for tests. */
export function countPendingOperations(db: HostDatabase): number {
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(pendingOperations)
      .get()?.count ?? 0
  );
}
