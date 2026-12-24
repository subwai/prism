import type { CatalogDatabase } from '#database/catalog-database';
import {
  deleteHandOver,
  handOverOf,
  handOversKeptBefore,
  keepHandOverProgress,
} from '#repositories/hand-overs';
import {
  deleteHandedOverFilesOfLibrary,
  type HandedOverRow,
  keepHandedOverFile,
} from '#repositories/handed-over-files';
import { DAY_MS } from '@prism/shared';
import { READABLE_DETAILS_FORMATS } from '@prism/sync';

/**
 * Handed-over files still waiting this long after their hand-over's last page are dropped: their
 * folders were never read here, or the files changed, so they would be read anyway.
 */
const HAND_OVER_KEPT_MS = 30 * DAY_MS;

/** A page of a hand-over, as a receiving catalog keeps it. */
export interface HandOverPageToKeep {
  /** Names the hand-over; a page of another than the one under way starts it over. */
  handOverId: string;
  /** The format of every file's details; see `DETAILS_FORMAT_VERSION` in `@prism/sync`. */
  detailsFormat: number;
  files: Omit<HandedOverRow, 'detailsFormat'>[];
  /** Where the sender carries on from after this page. */
  resumeFrom: string;
  isLast: boolean;
}

/** What keeping a page did. */
export type KeptPage =
  | { kind: 'kept' }
  /** The page's details are in a format this build doesn't read, so none were kept. */
  | { kind: 'unreadable-format'; readableFormats: readonly number[] };

/**
 * Keeps a page of a hand-over, with how far the hand-over got, so one cut off carries on where it
 * stopped. A page of another hand-over than the one under way drops what that one kept first.
 */
export function keepHandOverPage(
  db: CatalogDatabase,
  library: number,
  page: HandOverPageToKeep,
  nowMs: number,
): KeptPage {
  if (!READABLE_DETAILS_FORMATS.includes(page.detailsFormat)) {
    return { kind: 'unreadable-format', readableFormats: READABLE_DETAILS_FORMATS };
  }
  if (handOverOf(db, library)?.handOverId !== page.handOverId) {
    deleteHandedOverFilesOfLibrary(db, library);
  }
  for (const file of page.files) {
    keepHandedOverFile(db, library, { ...file, detailsFormat: page.detailsFormat });
  }
  keepHandOverProgress(db, library, {
    finishedMs: page.isLast ? nowMs : null,
    handOverId: page.handOverId,
    keptMs: nowMs,
    resumeFrom: page.resumeFrom,
  });
  return { kind: 'kept' };
}

/** Drops the hand-overs, and the files they left waiting, whose last page came a month ago. */
export function pruneHandOvers(db: CatalogDatabase, nowMs: number): void {
  for (const library of handOversKeptBefore(db, nowMs - HAND_OVER_KEPT_MS)) {
    forgetHandOver(db, library);
  }
}

/** Forgets `library`'s hand-over and every file it left waiting. */
export function forgetHandOver(db: CatalogDatabase, library: number): void {
  deleteHandedOverFilesOfLibrary(db, library);
  deleteHandOver(db, library);
}
