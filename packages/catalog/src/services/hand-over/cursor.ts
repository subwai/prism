import { KIND_CODES } from '#repositories/queries/codes';

/**
 * Where a hand-over's sender is in its catalog: the kind it is sending, photos then videos, and
 * the last entry number of that kind it sent. A receiver keeps it as text it never reads, and
 * gives it back for the sender to carry on from; this module is the one place that reads it.
 */
export interface HandOverCursor {
  kind: number;
  after: number;
}

/** The kinds a hand-over sends, in order. */
export const KINDS_HANDED_OVER = [KIND_CODES.image, KIND_CODES.video];

/** Where a hand-over starts. */
const FIRST_CURSOR: HandOverCursor = { after: 0, kind: KIND_CODES.image };

/** `cursor` as the text a receiver keeps, as `<kind>:<entry>`. */
export function writeCursor(cursor: HandOverCursor): string {
  return `${cursor.kind}:${cursor.after}`;
}

/** The cursor `text` names, or the start for text that names none, as from another build. */
export function readCursor(text: string): HandOverCursor {
  const match = /^(?<kind>\d+):(?<after>\d+)$/u.exec(text);
  const kind = Number(match?.groups?.kind);
  const after = Number(match?.groups?.after);
  if (!match || !KINDS_HANDED_OVER.includes(kind) || !Number.isSafeInteger(after)) {
    return FIRST_CURSOR;
  }
  return { after, kind };
}
