import type { CatalogDatabase } from '#database/catalog-database';
import { handOverOf } from '#repositories/hand-overs';

/** How far the hand-over a library last took got. */
export interface CatalogHandOverState {
  /** Names it, as its sender does, or `null` if the library took none. */
  handOverId: string | null;
  /** Where its sender carries on from, as its last page kept said. */
  resumeFrom: string | null;
  /** Whether its last page came. */
  isFinished: boolean;
}

/** How far `library`'s last hand-over got. */
export function handOverState(db: CatalogDatabase, library: number): CatalogHandOverState {
  const progress = handOverOf(db, library);
  return {
    handOverId: progress?.handOverId ?? null,
    isFinished: progress?.finishedMs !== null && progress?.finishedMs !== undefined,
    resumeFrom: progress?.resumeFrom ?? null,
  };
}
