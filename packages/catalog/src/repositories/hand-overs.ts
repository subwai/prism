import type { CatalogDatabase } from '#database/catalog-database';
import { handOvers } from '#database/photo-index/schema';
import { excluded } from '#repositories/queries/sql-helpers';
import { eq, lt } from 'drizzle-orm';

/** How far a library's last hand-over got. */
export interface HandOverProgress {
  /** Names the hand-over, as its sender does. */
  handOverId: string;
  /** Where its sender carries on from, as the last page kept said. */
  resumeFrom: string;
  /** When its last page was kept, or `null` while more are to come. */
  finishedMs: number | null;
  /** When a page of it was last kept. */
  keptMs: number;
}

/** How far `library`'s last hand-over got, if it took one. */
export function handOverOf(db: CatalogDatabase, library: number): HandOverProgress | undefined {
  return db
    .select({
      finishedMs: handOvers.finishedMs,
      handOverId: handOvers.handOverId,
      keptMs: handOvers.keptMs,
      resumeFrom: handOvers.resumeFrom,
    })
    .from(handOvers)
    .where(eq(handOvers.library, library))
    .get();
}

/** Keeps how far `library`'s hand-over got, in place of what was kept before. */
export function keepHandOverProgress(
  db: CatalogDatabase,
  library: number,
  progress: HandOverProgress,
): void {
  db.insert(handOvers)
    .values({ ...progress, library })
    .onConflictDoUpdate({
      set: {
        finishedMs: excluded(handOvers.finishedMs),
        handOverId: excluded(handOvers.handOverId),
        keptMs: excluded(handOvers.keptMs),
        resumeFrom: excluded(handOvers.resumeFrom),
      },
      target: handOvers.library,
    })
    .run();
}

/** The libraries whose hand-overs last kept a page before `keptMs`. */
export function handOversKeptBefore(db: CatalogDatabase, keptMs: number): number[] {
  return db
    .select({ library: handOvers.library })
    .from(handOvers)
    .where(lt(handOvers.keptMs, keptMs))
    .all()
    .map((row) => row.library);
}

/** Forgets `library`'s hand-over. */
export function deleteHandOver(db: CatalogDatabase, library: number): void {
  db.delete(handOvers).where(eq(handOvers.library, library)).run();
}
