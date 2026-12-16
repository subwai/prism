import { type CatalogDatabase, transaction } from '#database/catalog-database';
import { confirmAdds, countUnfiledAdds, deleteAddOf } from '#repositories/outbox/adds';
import { readDeviceNumbering } from '#repositories/outbox/device';
import {
  confirmNotesThrough,
  countUnconfirmedNotes,
  firstUnconfirmedSequence,
  noteJsonOf,
} from '#repositories/outbox/notes';
import { insertSetAsideNote, listSetAsideNotes } from '#repositories/outbox/set-aside-notes';
import { dropSettledNotes } from '#services/outbox/settle';
import { joinEntryId } from '@prism/shared';
import { type NoteEdit, type NoteResult, readNote } from '@prism/sync';

// The primary host answers each of this Mac's notes with a result, in order of sequence: applied,
// superseded by a later edit, filed (for an added file) or set aside. This records them.

/**
 * The sequence number up to which the outbox holds the primary's results: every note up to it is
 * confirmed. The next look asks for the results after it, which also tells the host it may
 * forget those before. The host confirms an unbroken run, so the oldest unconfirmed note is just
 * past it.
 */
export function noteResultsThrough(db: CatalogDatabase): number {
  const first = firstUnconfirmedSequence(db);
  if (first !== null) {
    return first - 1;
  }
  return readDeviceNumbering(db)?.lastSequence ?? 0;
}

/** The file or folder `edit` names, as the list of set-aside notes shows it. */
function pathNamedBy(edit: NoteEdit): string {
  switch (edit.kind) {
    case 'rate-file':
    case 'rename-file':
    case 'change-keyword': {
      return edit.file.path;
    }
    case 'rate-folder':
    case 'rename-folder': {
      return edit.folder.path;
    }
    case 'trash': {
      return edit.scope.folderPath;
    }
    case 'add-file': {
      return joinEntryId(edit.folderPath, edit.fileName);
    }
    default: {
      return edit satisfies never;
    }
  }
}

/** The edit of the outbox's note `sequence`, or `null` if it has none it can read. */
function editOf(db: CatalogDatabase, sequence: number): NoteEdit | null {
  const json = noteJsonOf(db, sequence);
  if (json === null) {
    return null;
  }
  const read = readNote(JSON.parse(json));
  return read.kind === 'valid' ? read.note.edit : null;
}

/**
 * Keeps a set-aside result to show the user. An add set aside is never filed, so it stops
 * showing at once; returns where its file waits on this Mac, which is no longer needed.
 */
function setAside(
  db: CatalogDatabase,
  { result, nowMs }: { result: NoteResult; nowMs: number },
): string | null {
  const { outcome } = result;
  const edit = editOf(db, result.sequence);
  if (outcome.kind !== 'set-aside' || !edit) {
    return null;
  }
  insertSetAsideNote(db, {
    detail: outcome.detail,
    editKind: edit.kind,
    opId: result.opId,
    path: pathNamedBy(edit),
    reason: outcome.reason,
    sequence: result.sequence,
    setAsideMs: nowMs,
  });
  return edit.kind === 'add-file' ? deleteAddOf(db, result.opId) : null;
}

/** Records one result; returns the local file it made unneeded, if any. */
function recordResult(
  db: CatalogDatabase,
  { result, nowMs }: { result: NoteResult; nowMs: number },
): string | null {
  switch (result.outcome.kind) {
    case 'applied':
    case 'superseded': {
      return null;
    }
    case 'filed':
    case 'already-there': {
      confirmAdds(db, [result.opId], result.change);
      return null;
    }
    case 'set-aside': {
      return setAside(db, { nowMs, result });
    }
    default: {
      return result.outcome satisfies never;
    }
  }
}

/**
 * Records the primary's `results`, in order of sequence with no gaps: confirms each note, marks
 * filed adds filed, and keeps set-aside notes to show. A note confirmed shows until this catalog
 * has caught up with the result's change. Returns the files waiting on this Mac that are no
 * longer needed, for the caller to delete.
 */
export function recordNoteResults(
  db: CatalogDatabase,
  { results, nowMs }: { results: NoteResult[]; nowMs: number },
): string[] {
  const last = results.at(-1);
  if (!last) {
    return [];
  }
  const unneededFiles = transaction(db, () => {
    const files = results.flatMap((result) => recordResult(db, { nowMs, result }) ?? []);
    // The host applies notes in order, so the last result's change holds every earlier one too.
    confirmNotesThrough(db, last.sequence, last.change);
    return files;
  });
  dropSettledNotes(db);
  return unneededFiles;
}

/** What waits in the outbox, as the activity panel shows it. */
export interface OutboxSummary {
  /** Notes the primary host has not answered yet. */
  waitingNotes: number;
  /** Files added here that the primary host has not filed yet. */
  waitingAdds: number;
  /** Their size, in bytes. */
  waitingAddBytes: number;
  /** Notes the host set aside that the user hasn't dismissed. */
  setAsideNotes: number;
}

/** Counts what waits in the outbox. */
export function summarizeOutbox(db: CatalogDatabase): OutboxSummary {
  const adds = countUnfiledAdds(db);
  return {
    setAsideNotes: listSetAsideNotes(db).length,
    waitingAddBytes: adds.bytes,
    waitingAdds: adds.count,
    waitingNotes: countUnconfirmedNotes(db),
  };
}
