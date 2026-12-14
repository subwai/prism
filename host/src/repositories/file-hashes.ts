import type { HostDatabase } from '#database/open';
import { fileHashes } from '#database/schema';
import { and, eq } from 'drizzle-orm';

/** A library file as a look at it found it: what its hash is kept by. */
export interface HashedFileState {
  /** Exact decimal file ID on the library's disk. */
  fileId: string;
  sizeBytes: number;
  modifiedMs: number;
}

/**
 * The hash kept for the file `state` describes, or `null` if none is kept, or the one kept was
 * taken while the file had another size or modified time. Found by the table's primary key.
 */
export function findFileHash(db: HostDatabase, state: HashedFileState): string | null {
  const row = db
    .select({ contentHash: fileHashes.contentHash })
    .from(fileHashes)
    .where(
      and(
        eq(fileHashes.fileId, state.fileId),
        eq(fileHashes.sizeBytes, state.sizeBytes),
        eq(fileHashes.modifiedMs, state.modifiedMs),
      ),
    )
    .get();
  return row?.contentHash ?? null;
}

/** Keeps `contentHash` for the file `state` describes, replacing whatever was kept for it. */
export function storeFileHash(db: HostDatabase, state: HashedFileState, contentHash: string): void {
  const row = { ...state, contentHash };
  db.insert(fileHashes)
    .values(row)
    .onConflictDoUpdate({ set: row, target: fileHashes.fileId })
    .run();
}

/** Forgets every kept hash, as when the host's library moves to another disk. */
export function deleteAllFileHashes(db: HostDatabase): void {
  db.delete(fileHashes).run();
}
