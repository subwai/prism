import type { CatalogDatabase } from '#database/catalog-database';
import { setAsideNotes } from '#database/outbox/schema';
import { isIn } from '#repositories/queries/sql-helpers';
import type { SetAsideReason } from '@prism/sync';
import { asc } from 'drizzle-orm';

/** One of this Mac's notes the primary host set aside rather than applied; see `set_aside_notes`. */
export interface SetAsideNote {
  opId: string;
  sequence: number;
  /** What the note did, as its edit's `kind`, such as `rate-file` or `trash`. */
  editKind: string;
  /** The file or folder it edits, or for an add the path it was to have. */
  path: string;
  reason: SetAsideReason;
  /** Why, in the host's words. */
  detail: string;
  setAsideMs: number;
}

/** Stores a set-aside note; one stored already is left as it is. */
export function insertSetAsideNote(db: CatalogDatabase, note: SetAsideNote): void {
  db.insert(setAsideNotes).values(note).onConflictDoNothing().run();
}

/**
 * Every set-aside note, oldest first. The table holds only what the user hasn't dismissed yet, a
 * handful of rows, so it is read whole.
 */
export function listSetAsideNotes(db: CatalogDatabase): SetAsideNote[] {
  return db
    .select()
    .from(setAsideNotes)
    .orderBy(asc(setAsideNotes.sequence))
    .all()
    .map((row) => Object.assign(row, { reason: row.reason as SetAsideReason }));
}

/** Removes the set-aside notes `opIds`, once the user has dismissed them. */
export function deleteSetAsideNotes(db: CatalogDatabase, opIds: string[]): void {
  db.delete(setAsideNotes).where(isIn(setAsideNotes.opId, opIds)).run();
}
