import type { HostDatabase } from '#database/open';
import { writingPause } from '#database/schema';

/** The pause in writing, if the host has stopped writing into its library. */
export interface WritingPause {
  /** The photo seen rewritten whole, as a library path. */
  path: string;
  sinceMs: number;
}

/** The pause in writing, or `null` while the host writes. */
export function findWritingPause(db: HostDatabase): WritingPause | null {
  return (
    db
      .select({ path: writingPause.path, sinceMs: writingPause.sinceMs })
      .from(writingPause)
      .get() ?? null
  );
}

/** Records that the host stopped writing, unless it had already. */
export function insertWritingPause(db: HostDatabase, pause: WritingPause): void {
  db.insert(writingPause)
    .values({ id: 1, ...pause })
    .onConflictDoNothing()
    .run();
}

/** Forgets the pause, as an owner turns writing back on. */
export function deleteWritingPause(db: HostDatabase): void {
  db.delete(writingPause).run();
}
