import type { HostDatabase } from '#database/open';
import { operations } from '#database/schema';
import { asc, gt, lte } from 'drizzle-orm';

/** One entry of the operation log as the host keeps it. */
export interface StoredOperation {
  sequence: number;
  recordedAtMs: number;
  sizeBytes: number;
  entryText: string;
  entryHash: string;
}

/** What trimming reads of an entry: never its text. */
export type OperationSize = Pick<StoredOperation, 'recordedAtMs' | 'sequence' | 'sizeBytes'>;

export function insertOperation(db: HostDatabase, operation: StoredOperation): void {
  db.insert(operations).values(operation).run();
}

/** Up to `limit` entry texts after `afterSequence`, in order, by the primary key. */
export function listOperationTextsAfter(
  db: HostDatabase,
  query: { afterSequence: number; limit: number },
): Pick<StoredOperation, 'entryText' | 'sequence'>[] {
  return db
    .select({ entryText: operations.entryText, sequence: operations.sequence })
    .from(operations)
    .where(gt(operations.sequence, query.afterSequence))
    .orderBy(asc(operations.sequence))
    .limit(query.limit)
    .all();
}

/** Up to `limit` of the oldest entries after `afterSequence`, without their text. */
export function listOperationSizesAfter(
  db: HostDatabase,
  query: { afterSequence: number; limit: number },
): OperationSize[] {
  return db
    .select({
      recordedAtMs: operations.recordedAtMs,
      sequence: operations.sequence,
      sizeBytes: operations.sizeBytes,
    })
    .from(operations)
    .where(gt(operations.sequence, query.afterSequence))
    .orderBy(asc(operations.sequence))
    .limit(query.limit)
    .all();
}

/** The oldest entry's sequence, by the primary key, or `null` while the log holds none. */
export function findOldestOperationSequence(db: HostDatabase): number | null {
  const row = db
    .select({ sequence: operations.sequence })
    .from(operations)
    .orderBy(asc(operations.sequence))
    .limit(1)
    .get();
  return row?.sequence ?? null;
}

/** Deletes the entries from the oldest up to `throughSequence`, a range of the primary key. */
export function deleteOperationsThrough(db: HostDatabase, throughSequence: number): void {
  db.delete(operations).where(lte(operations.sequence, throughSequence)).run();
}

export function deleteAllOperations(db: HostDatabase): void {
  db.delete(operations).run();
}
