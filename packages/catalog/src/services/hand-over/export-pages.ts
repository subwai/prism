import type { CatalogDatabase } from '#database/catalog-database';
import {
  countDetailsReadAfter,
  detailsReadAfter,
  type DetailsToHandOver,
} from '#repositories/entries/hand-over-entries';
import { KIND_CODES } from '#repositories/queries/codes';
import { KINDS_HANDED_OVER, readCursor, writeCursor } from '#services/hand-over/cursor';

/** A photo or video a hand-over sends, with whether it is a video, which names its thumbnail. */
export interface FileToHandOver extends DetailsToHandOver {
  isVideo: boolean;
}

/** A page of what a catalog hands over, and where the next page starts. */
export interface HandOverExportPage {
  files: FileToHandOver[];
  /** Where the next page starts, to give to `readHandOverPage`, and for a receiver to keep. */
  resumeFrom: string;
  /** Whether nothing is left to send after this page. */
  isLast: boolean;
}

/**
 * The next page of photos and videos of `library` whose details were read, after `resumeFrom`
 * (`''` to start): photos first, then videos, each in order of entry number. A page holds at most
 * `limit` files, and fewer where one kind ends.
 */
export function readHandOverPage(
  db: CatalogDatabase,
  library: number,
  options: { resumeFrom: string; limit: number },
): HandOverExportPage {
  const { kind, after } = readCursor(options.resumeFrom);
  const rows = detailsReadAfter(db, library, { after, kind, limit: options.limit });
  const isVideo = kind === KIND_CODES.video;
  const files = rows.map((row) => Object.assign(row, { isVideo }));
  const last = rows.at(-1);
  if (last) {
    return { files, isLast: false, resumeFrom: writeCursor({ after: last.entry, kind }) };
  }
  const nextKind = KINDS_HANDED_OVER[KINDS_HANDED_OVER.indexOf(kind) + 1];
  if (nextKind === undefined) {
    return { files, isLast: true, resumeFrom: writeCursor({ after, kind }) };
  }
  return { files, isLast: false, resumeFrom: writeCursor({ after: 0, kind: nextKind }) };
}

/** How many files are left to hand over after `resumeFrom`, for showing how far it has got. */
export function countLeftToHandOver(
  db: CatalogDatabase,
  library: number,
  resumeFrom: string,
): number {
  const { kind, after } = readCursor(resumeFrom);
  const later = KINDS_HANDED_OVER.slice(KINDS_HANDED_OVER.indexOf(kind) + 1);
  return [{ after, kind }, ...later.map((next) => ({ after: 0, kind: next }))].reduce(
    (total, from) => total + countDetailsReadAfter(db, library, from),
    0,
  );
}
