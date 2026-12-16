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

/**
 * Up to `limit` notes the primary has not confirmed, numbered after `afterSequence`, oldest
 * first, as they must be sent.
 */
export function unconfirmedNotes(
  db: CatalogDatabase,
  { afterSequence, limit }: { afterSequence: number; limit: number },
): OutboxNote[] {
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
    WHERE ${notes.confirmedChangeNumber} IS NULL AND ${notes.sequence} > ${afterSequence}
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

/** The sequence number of the oldest note the primary has not confirmed, or `null` if none. */
export function firstUnconfirmedSequence(db: CatalogDatabase): number | null {
  const row = db.get<{ sequence: number | null }>(sql`
    SELECT min(${notes.sequence}) AS sequence FROM ${notes} INDEXED BY notes_unconfirmed
    WHERE ${notes.confirmedChangeNumber} IS NULL`);
  return row?.sequence ?? null;
}

/** How many notes the primary has not confirmed. */
export function countUnconfirmedNotes(db: CatalogDatabase): number {
  const row = db.get<{ count: number }>(sql`
    SELECT count(*) AS count FROM ${notes} INDEXED BY notes_unconfirmed
    WHERE ${notes.confirmedChangeNumber} IS NULL`);
  return row?.count ?? 0;
}

/** The JSON text of the note numbered `sequence`, or `null` if the outbox has no such note. */
export function noteJsonOf(db: CatalogDatabase, sequence: number): string | null {
  const row = db.get<{ noteJson: string }>(sql`
    SELECT ${notes.noteJson} AS noteJson FROM ${notes} WHERE ${notes.sequence} = ${sequence}`);
  return row?.noteJson ?? null;
}
