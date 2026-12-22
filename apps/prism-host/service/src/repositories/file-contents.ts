import type { HostDatabase } from '#database/open';
import { fileContents } from '#database/schema';
import { isAtOrInside, movedPath } from '#repositories/library-paths';
import { eq } from 'drizzle-orm';

/** A file's content as the primary last read it whole. */
export interface KeptFileContents {
  sizeBytes: number;
  modifiedMs: number;
  /** `sha256-4mib-blocks:<hex>`. */
  contentHash: string;
  /** The block-hash table's binary form, for a file over 16 MiB; `null` for a smaller one. */
  blockTable: Uint8Array | null;
}

/** What was kept of the file at `path`, whatever its state now, or `null`. */
export function findFileContents(db: HostDatabase, path: string): KeptFileContents | null {
  const row = db
    .select({
      blockTable: fileContents.blockTable,
      contentHash: fileContents.contentHash,
      modifiedMs: fileContents.modifiedMs,
      sizeBytes: fileContents.sizeBytes,
    })
    .from(fileContents)
    .where(eq(fileContents.path, path))
    .get();
  return row ?? null;
}

export function saveFileContents(db: HostDatabase, path: string, kept: KeptFileContents): void {
  const row = { ...kept, blockTable: kept.blockTable && Buffer.from(kept.blockTable) };
  db.insert(fileContents)
    .values({ ...row, path })
    .onConflictDoUpdate({ set: row, target: fileContents.path })
    .run();
}

/** Moves what is kept of `from`, and of every file inside it, to its new path `to`. */
export function moveFileContents(db: HostDatabase, move: { from: string; to: string }): void {
  db.update(fileContents)
    .set({ path: movedPath(fileContents.path, move) })
    .where(isAtOrInside(fileContents.path, move.from))
    .run();
}

/** Drops what is kept of `path`, and of every file inside it if `path` was a folder. */
export function deleteFileContents(db: HostDatabase, path: string): void {
  db.delete(fileContents).where(isAtOrInside(fileContents.path, path)).run();
}

/** Drops every cached file hash and block table, as when the host switches to another library. */
export function deleteAllFileContents(db: HostDatabase): void {
  db.delete(fileContents).run();
}
