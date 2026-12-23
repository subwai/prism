import type { HostDatabase } from '#database/open';
import { operationLogHead } from '#database/schema';
import { eq } from 'drizzle-orm';

/** The newest entry of the operation log, and the size of what it keeps. */
export interface OperationLogHead {
  lastSequence: number;
  lastHash: string;
  /** The UTF-8 length of every entry text still kept, added up. */
  keptBytes: number;
}

const HEAD_ID = 1;

/** The log's head, or `null` before its first entry. */
export function findOperationLogHead(db: HostDatabase): OperationLogHead | null {
  const row = db
    .select({
      keptBytes: operationLogHead.keptBytes,
      lastHash: operationLogHead.lastHash,
      lastSequence: operationLogHead.lastSequence,
    })
    .from(operationLogHead)
    .where(eq(operationLogHead.id, HEAD_ID))
    .get();
  return row ?? null;
}

export function saveOperationLogHead(db: HostDatabase, head: OperationLogHead): void {
  const row = { ...head, id: HEAD_ID };
  db.insert(operationLogHead)
    .values(row)
    .onConflictDoUpdate({ set: head, target: operationLogHead.id })
    .run();
}

export function deleteOperationLogHead(db: HostDatabase): void {
  db.delete(operationLogHead).run();
}
