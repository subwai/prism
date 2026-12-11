import type { CatalogDatabase } from '#database/catalog-database';
import { notes } from '#database/outbox/schema';
import { isSettled } from '#repositories/queries/settled';
import { isIn } from '#repositories/queries/sql-helpers';
import type { SignedNote } from '@prism/sync';
import { sql } from 'drizzle-orm';

/** A note of the outbox, as it goes to the primary host. */
export interface OutboxNote {
  /** The device's own number for the note. */
  sequence: number;
  opId: string;
  signedNote: SignedNote;
}

/**
 * Where the primary host's catalog holds a change it confirmed: its epoch and its change number,
 * which this Mac's catalog reaches once it has caught up.
 */
export interface HostChange {
  epoch: string;
  changeNumber: number;
}

/** Stores a signed note. */
export function insertNote(db: CatalogDatabase, { opId, sequence, signedNote }: OutboxNote): void {
  db.insert(notes)
    .values({
      noteJson: signedNote.noteJson,
      opId,
      sequence,
      signature: signedNote.signature,
      signerKey: signedNote.signerKey,
    })
    .run();
}

/** Up to `limit` notes the primary has not confirmed, oldest first, as they must be sent. */
export function unconfirmedNotes(db: CatalogDatabase, limit: number): OutboxNote[] {
  const rows = db.all<{
    sequence: number;
    opId: string;
    noteJson: string;
    signature: string;
    signerKey: string;
  }>(sql`
    SELECT ${notes.sequence} AS sequence, ${notes.opId} AS opId, ${notes.noteJson} AS noteJson,
      ${notes.signature} AS signature, ${notes.signerKey} AS signerKey
    FROM ${notes} INDEXED BY notes_unconfirmed
    WHERE ${notes.confirmedChangeNumber} IS NULL
    ORDER BY ${notes.sequence} LIMIT ${limit}`);
  return rows.map(({ noteJson, opId, sequence, signature, signerKey }) => ({
    opId,
    sequence,
    signedNote: { noteJson, signature, signerKey },
  }));
}

/**
 * Marks every unconfirmed note up to `sequence` as confirmed, held by the host's catalog at
 * `change`. The primary confirms an unbroken run, so they all go together.
 */
export function confirmNotesThrough(
  db: CatalogDatabase,
  sequence: number,
  change: HostChange,
): void {
  db.run(sql`
    UPDATE ${notes} INDEXED BY notes_unconfirmed
    SET confirmed_epoch = ${change.epoch}, confirmed_change_number = ${change.changeNumber}
    WHERE ${notes.confirmedChangeNumber} IS NULL AND ${notes.sequence} <= ${sequence}`);
}

/** The sequence numbers of the notes this catalog now holds the changes of. */
export function settledNoteSequences(db: CatalogDatabase): number[] {
  return db
    .all<{ sequence: number }>(sql`
      SELECT ${notes.sequence} AS sequence FROM ${notes} INDEXED BY notes_confirmed
      WHERE ${isSettled(notes)}`)
    .map((row) => row.sequence);
}

/** Removes the notes numbered `sequences`. */
export function deleteNotes(db: CatalogDatabase, sequences: number[]): void {
  db.delete(notes).where(isIn(notes.sequence, sequences)).run();
}
