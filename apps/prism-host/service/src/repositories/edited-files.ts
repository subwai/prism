import type { HostDatabase } from '#database/open';
import { editedFiles } from '#database/schema';
import { isAtOrInside, movedPath } from '#repositories/library-paths';
import type { LastPrismWrite } from '@prism/sync';
import { eq } from 'drizzle-orm';

/** How the last applied note left the file at `path`, or `null` if none wrote it. */
export function findEditedFile(db: HostDatabase, path: string): LastPrismWrite | null {
  const row = db
    .select({
      modifiedTimeMs: editedFiles.modifiedMs,
      opId: editedFiles.opId,
      sizeBytes: editedFiles.sizeBytes,
    })
    .from(editedFiles)
    .where(eq(editedFiles.path, path))
    .get();
  return row ?? null;
}

/** Records how the note `write.opId` left the file at `path`. */
export function saveEditedFile(db: HostDatabase, path: string, write: LastPrismWrite): void {
  const row = {
    modifiedMs: write.modifiedTimeMs,
    opId: write.opId,
    path,
    sizeBytes: write.sizeBytes,
  };
  db.insert(editedFiles)
    .values(row)
    .onConflictDoUpdate({ set: row, target: editedFiles.path })
    .run();
}

/** Moves what is kept of `from`, and of every file inside it, to its new path `to`. */
export function moveEditedFiles(db: HostDatabase, move: { from: string; to: string }): void {
  db.update(editedFiles)
    .set({ path: movedPath(editedFiles.path, move) })
    .where(isAtOrInside(editedFiles.path, move.from))
    .run();
}
