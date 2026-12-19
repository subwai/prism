import type { HostDatabase } from '#database/open';
import { notes } from '#database/schema';
import type { SignedNote } from '@prism/sync';
import { and, eq, sql } from 'drizzle-orm';

/** A note as the host keeps it until it is applied; see the `notes` table. */
export interface StoredNote {
  opId: string;
  deviceId: string;
  sequence: number;
  signedNote: SignedNote;
  /** What an owner said of it, if it waits for an owner. */
  ownerDecision: 'apply' | 'set-aside' | null;
  /** Whether the host had started writing its change when it last stopped. */
  applyStarted: boolean;
}

/** A note just received, to keep. */
export interface NoteToKeep {
  opId: string;
  deviceId: string;
  sequence: number;
  signedNote: SignedNote;
  receivedAtMs: number;
}

/** How keeping a note went: kept now, kept before, or its number is another note's. */
export type KeepNoteResult = 'kept' | 'already-kept' | 'sequence-taken';

/**
 * Keeps `note` unless the host has it already, by its op ID, or holds another note from the same
 * device with the same number. Found by the primary key and `notes_device_sequence`.
 */
export function insertNote(db: HostDatabase, note: NoteToKeep): KeepNoteResult {
  const inserted = db
    .insert(notes)
    .values({
      deviceId: note.deviceId,
      noteJson: note.signedNote.noteJson,
      opId: note.opId,
      receivedAtMs: note.receivedAtMs,
      sequence: note.sequence,
      signature: note.signedNote.signature,
      signerKey: note.signedNote.signerKey,
    })
    .onConflictDoNothing()
    .run();
  if (inserted.changes > 0) {
    return 'kept';
  }
  const sameOpId = db
    .select({ opId: notes.opId })
    .from(notes)
    .where(eq(notes.opId, note.opId))
    .get();
  return sameOpId ? 'already-kept' : 'sequence-taken';
}

const storedColumns = {
  applyStarted: notes.applyStarted,
  deviceId: notes.deviceId,
  noteJson: notes.noteJson,
  opId: notes.opId,
  ownerDecision: notes.ownerDecision,
  sequence: notes.sequence,
  signature: notes.signature,
  signerKey: notes.signerKey,
};

/** A `notes` row as `storedColumns` reads it. */
interface StoredRow {
  applyStarted: boolean;
  deviceId: string;
  noteJson: string;
  opId: string;
  ownerDecision: 'apply' | 'set-aside' | null;
  sequence: number;
  signature: string;
  signerKey: string;
}

function storedNoteOf(row: StoredRow): StoredNote {
  return {
    applyStarted: row.applyStarted,
    deviceId: row.deviceId,
    opId: row.opId,
    ownerDecision: row.ownerDecision,
    sequence: row.sequence,
    signedNote: { noteJson: row.noteJson, signature: row.signature, signerKey: row.signerKey },
  };
}

/** The device's note numbered `sequence`, if the host holds it, through `notes_device_sequence`. */
export function findDeviceNote(
  db: HostDatabase,
  place: { deviceId: string; sequence: number },
): StoredNote | null {
  const row = db
    .select(storedColumns)
    .from(notes)
    .where(and(eq(notes.deviceId, place.deviceId), eq(notes.sequence, place.sequence)))
    .get();
  return row ? storedNoteOf(row) : null;
}

/** The note with `opId`, if the host holds it, by the primary key. */
export function findNote(db: HostDatabase, opId: string): StoredNote | null {
  const row = db.select(storedColumns).from(notes).where(eq(notes.opId, opId)).get();
  return row ? storedNoteOf(row) : null;
}

/** The devices the host holds notes from, through `notes_device_sequence`. */
export function listDevicesWithNotes(db: HostDatabase): string[] {
  return db
    .selectDistinct({ deviceId: notes.deviceId })
    .from(notes)
    .all()
    .map((row) => row.deviceId);
}

/** The lowest number of the device's notes the host holds, or `null` if it holds none. */
export function findLowestDeviceSequence(db: HostDatabase, deviceId: string): number | null {
  const row = db
    .select({
      sequence: sql<number | null>`min(${notes.sequence})`.mapWith((value) =>
        value === null ? null : Number(value),
      ),
    })
    .from(notes)
    .where(eq(notes.deviceId, deviceId))
    .get();
  return row?.sequence ?? null;
}

/** Records that the host is about to write the note's change into the library. */
export function markApplyStarted(db: HostDatabase, opId: string): void {
  db.update(notes).set({ applyStarted: true }).where(eq(notes.opId, opId)).run();
}

/** Records an owner's word on a note that waits for one. Returns whether the note was there. */
export function saveOwnerDecision(
  db: HostDatabase,
  decision: { opId: string; decision: 'apply' | 'set-aside' },
): boolean {
  const updated = db
    .update(notes)
    .set({ ownerDecision: decision.decision })
    .where(eq(notes.opId, decision.opId))
    .run();
  return updated.changes > 0;
}

/** Deletes a note once its result is recorded. */
export function deleteNote(db: HostDatabase, opId: string): void {
  db.delete(notes).where(eq(notes.opId, opId)).run();
}
