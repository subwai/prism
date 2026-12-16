import type { FileState } from '#notes/applying/notes-library';
import type { PendingChange } from '#operations/pending-change';
import type { EditedValue } from '#repositories/last-edits';
import type { NoteOutcome, NoteWait, SetAsideReason } from '@prism/sync';

/** What the applier keeps of an applied note, beside its result. */
export interface EditRecords {
  /** The values whose last edit is now the note's. */
  editedValues: EditedValue[];
  /** A file the note wrote, and how it left it. */
  writtenFile: ({ path: string } & FileState) | null;
  /** A file or folder the note moved, whose kept edits move with it. */
  moved: { from: string; to: string } | null;
  /** What the note changed in the library's files, for the operation log. */
  fileChanges: PendingChange[];
}

/** How applying one note's edit went; see each kind. */
export type EditOutcome =
  /** The note's turn is over: its outcome, and what to keep of it. */
  | { kind: 'done'; outcome: NoteOutcome; records: EditRecords }
  /**
   * It can't be applied yet; it is tried again later. `fileChanges` are what it changed before it
   * had to stop, such as a Trash run cut short, logged now since the next try won't redo them.
   */
  | { kind: 'wait'; wait: NoteWait; fileChanges: PendingChange[] };

/** Nothing to keep beyond the result. */
export const NO_RECORDS: EditRecords = {
  editedValues: [],
  fileChanges: [],
  moved: null,
  writtenFile: null,
};

/**
 * A note set aside for `reason`, never applied; `detail` says why in words. `records` keeps what
 * it changed before it stopped, if it changed anything.
 */
export function setAside(
  reason: SetAsideReason,
  detail: string,
  records: Partial<EditRecords> = {},
): EditOutcome {
  return {
    kind: 'done',
    outcome: { detail, kind: 'set-aside', reason },
    records: { ...NO_RECORDS, ...records },
  };
}

/** A note that can't be applied yet, for the reason `wait`, having changed nothing. */
export function waitFor(wait: NoteWait): EditOutcome {
  return { fileChanges: [], kind: 'wait', wait };
}

/** A note that changed nothing, as a later edit of the same value came first. */
export function superseded(laterDeviceId: string): EditOutcome {
  return { kind: 'done', outcome: { kind: 'superseded', laterDeviceId }, records: NO_RECORDS };
}

/** A note applied, keeping `records`. */
export function applied(records: Partial<EditRecords>): EditOutcome {
  return { kind: 'done', outcome: { kind: 'applied' }, records: { ...NO_RECORDS, ...records } };
}
