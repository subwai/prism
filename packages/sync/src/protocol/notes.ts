import { OpIdSchema } from '#notes/note-schema';
import { SignedNoteSchema } from '#notes/signed-note';
import { NonEmptyShortText, NonNegativeInt, PathText, PositiveInt } from '#protocol/primitives';
import { CatalogChangePointSchema } from '#protocol/uploads';
import {
  array,
  type InferOutput,
  literal,
  maxLength,
  picklist,
  pipe,
  strictObject,
  string,
  variant,
} from 'valibot';

// How a device hands its notes to the primary host, and how it learns what became of them:
//
// 1. It sends its notes, in order, to `notes`. The host checks each one and commits it before it
//    answers, and the answer says, note by note, whether it was kept. The device keeps every note
//    in its outbox until it has a result for it.
// 2. The host applies each device's notes in an unbroken run of sequence numbers, one at a time.
// 3. The device asks `notesResults` for the results after the last one it has. Each result names
//    the host catalog's change point that holds it, so the device drops the note once its copy of
//    the catalog has caught up that far. Asking for the results after a sequence number also tells
//    the host the device has those before it, so the host forgets them.
//
// An owner's device answers the notes that wait for an owner at `notesForOwner` and
// `notesDecision`, and turns writing back on at `notesWritingResume`.

/** The note paths of the host API. */
export const NOTE_API_PATHS = {
  notes: '/api/v1/notes',
  notesDecision: '/api/v1/notes/decision',
  notesForOwner: '/api/v1/notes/owner',
  notesResults: '/api/v1/notes/results',
  notesWritingResume: '/api/v1/notes/writing/resume',
} as const;

/** The most notes one request may send. A device with more sends them in turn. */
export const MAX_NOTES_PER_REQUEST = 256;

/**
 * The largest request of notes, in bytes: room for one Trash note with the most planned entries
 * (about 64 MB) and its envelope. A device sends a note that large on its own.
 */
export const MAX_NOTES_REQUEST_BYTES = 72 * 1024 * 1024;

/** The notes a device sends, in its own order. */
export const SendNotesRequestSchema = strictObject({
  notes: pipe(array(SignedNoteSchema), maxLength(MAX_NOTES_PER_REQUEST)),
});
export type SendNotesRequest = InferOutput<typeof SendNotesRequestSchema>;

/** Why the host would not keep a note. The device keeps it, and shows why. */
export const NOTE_REFUSALS = [
  /** The note's text doesn't read as a note. */
  'malformed',
  /** The note is in a format this host can't read; update Prism Host. */
  'unknown-version',
  /** It was signed by a key other than the sending device's. */
  'wrong-key',
  /** Its signature doesn't match its text. */
  'bad-signature',
  /** It names a device other than the one that sent it. */
  'wrong-device',
  /**
   * The host holds another note from this device with the same sequence number: the device was
   * probably copied, and needs a new device ID.
   */
  'sequence-taken',
] as const;
export type NoteRefusal = (typeof NOTE_REFUSALS)[number];

/** What the host did with one sent note, in the order they were sent. */
export const NoteReceiptSchema = variant('kind', [
  strictObject({
    /** Committed: the host will apply it in its turn. */
    kind: literal('kept'),
    opId: OpIdSchema,
    sequence: PositiveInt,
  }),
  strictObject({
    /** The host had it already, so it counts once. */
    kind: literal('already-kept'),
    opId: OpIdSchema,
    sequence: PositiveInt,
  }),
  strictObject({
    /** What was wrong, in words. */
    detail: string(),
    kind: literal('refused'),
    reason: picklist(NOTE_REFUSALS),
  }),
]);
export type NoteReceipt = InferOutput<typeof NoteReceiptSchema>;

export const SendNotesResponseSchema = strictObject({
  receipts: array(NoteReceiptSchema),
});
export type SendNotesResponse = InferOutput<typeof SendNotesResponseSchema>;

/** Why a note was set aside: shown to the user, never applied, never tried again. */
export const SET_ASIDE_REASONS = [
  /** No file or folder is at the note's path. */
  'missing',
  /** Something outside Prism changed the file since the note was made. */
  'changed-outside',
  /** A Trash note's scope covers other entries now than it planned. */
  'plan-changed',
  /** The host can't make this edit to this file, such as a keyword in a photo; see `detail`. */
  'cannot-apply',
  /** An owner set it aside, such as a note whose clock was too far ahead. */
  'by-owner',
] as const;
export type SetAsideReason = (typeof SET_ASIDE_REASONS)[number];

/** What became of an applied note. */
export const NoteOutcomeSchema = variant('kind', [
  strictObject({
    /** The edit is in the library, and in the catalog at the result's change point. */
    kind: literal('applied'),
  }),
  strictObject({
    /** A later edit of the same value was applied first, so this one changed nothing. */
    kind: literal('superseded'),
    /** The later edit's device. */
    laterDeviceId: NonEmptyShortText,
  }),
  strictObject({
    /** The host catalog's number for the new entry. */
    entry: PositiveInt,
    /** The added file was filed at `path`, under a free name if its own was taken. */
    kind: literal('filed'),
    path: PathText,
  }),
  strictObject({
    entry: PositiveInt,
    /** The library already held the same file, at `path`, so it wasn't filed again. */
    kind: literal('already-there'),
    path: PathText,
  }),
  strictObject({
    /** Why, in words, to show the user. */
    detail: string(),
    kind: literal('set-aside'),
    reason: picklist(SET_ASIDE_REASONS),
  }),
]);
export type NoteOutcome = InferOutput<typeof NoteOutcomeSchema>;

/** What became of one of a device's notes. */
export const NoteResultSchema = strictObject({
  /** The host catalog's change point that holds the outcome; drop the note once caught up. */
  change: CatalogChangePointSchema,
  opId: OpIdSchema,
  outcome: NoteOutcomeSchema,
  sequence: PositiveInt,
});
export type NoteResult = InferOutput<typeof NoteResultSchema>;

/** Why a device's next note isn't applied yet. */
export const NoteWaitSchema = variant('kind', [
  strictObject({
    /** Every note the host has from this device is applied. */
    kind: literal('nothing-waiting'),
  }),
  strictObject({
    /** The host is applying this device's notes, or will in a moment. */
    kind: literal('in-turn'),
  }),
  strictObject({
    /** An earlier note from this device hasn't arrived: send from `missingFrom` on. */
    kind: literal('waiting-for-earlier'),
    missingFrom: PositiveInt,
  }),
  strictObject({
    itemCount: NonNegativeInt,
    /** The note moves or renames more than about 500 items, so it waits for an owner. */
    kind: literal('waiting-for-owner'),
    opId: OpIdSchema,
  }),
  strictObject({
    aheadByMs: NonNegativeInt,
    /**
     * The note's clock is more than a day ahead of the host's. It waits until the host's clock
     * catches up, or an owner sets it aside.
     */
    kind: literal('clock-too-far-ahead'),
    opId: OpIdSchema,
  }),
  strictObject({
    /** An add note whose file the host doesn't have whole yet: upload it. */
    kind: literal('waiting-for-upload'),
    opId: OpIdSchema,
  }),
  strictObject({
    /** The library's folder can't be reached now. */
    kind: literal('library-offline'),
  }),
  strictObject({
    /** The host has stopped writing into the library; an owner turns it back on. */
    kind: literal('writing-paused'),
  }),
  strictObject({
    /** What went wrong, in words. */
    detail: string(),
    /**
     * Applying the device's next note failed in a way the host didn't expect, such as a note it
     * can no longer read. The host tries again at its next look, and an owner sees it too.
     */
    kind: literal('failed'),
  }),
]);
export type NoteWait = InferOutput<typeof NoteWaitSchema>;

/** Asks for a device's results after `afterSequence`, and says it has those up to it. */
export const NoteResultsRequestSchema = strictObject({
  afterSequence: NonNegativeInt,
});
export type NoteResultsRequest = InferOutput<typeof NoteResultsRequestSchema>;

export const NoteResultsResponseSchema = strictObject({
  /** In order of sequence, with no gaps. */
  results: array(NoteResultSchema),
  waiting: NoteWaitSchema,
});
export type NoteResultsResponse = InferOutput<typeof NoteResultsResponseSchema>;

/** Whether the host writes into its library. */
export const WritingStateSchema = variant('kind', [
  strictObject({ kind: literal('writing') }),
  strictObject({
    /**
     * The host saw a photo rewritten whole in place, as an older Prism build writes ratings over
     * the share, so it writes nothing until an owner turns writing back on.
     */
    kind: literal('paused'),
    /** The photo it saw rewritten, as a library path. */
    path: PathText,
    sinceMs: NonNegativeInt,
  }),
]);
export type WritingState = InferOutput<typeof WritingStateSchema>;

/** What an owner can say of a held note: apply it, or set it aside unapplied. */
export const OWNER_DECISIONS = ['apply', 'set-aside'] as const;

/** A note that waits for an owner's word. */
export const OwnerQuestionSchema = strictObject({
  /**
   * What the owner can say of it. A note held for its clock can only be set aside: applied, it
   * would beat every later edit of the same value until its time came.
   */
  decisions: array(picklist(OWNER_DECISIONS)),
  deviceId: NonEmptyShortText,
  /** How many items it moves or renames. */
  itemCount: NonNegativeInt,
  /** The note's kind, such as `trash` or `rename-folder`. */
  noteKind: NonEmptyShortText,
  opId: OpIdSchema,
  sequence: PositiveInt,
  /** Why it waits. */
  waiting: picklist(['too-many-items', 'clock-too-far-ahead']),
});
export type OwnerQuestion = InferOutput<typeof OwnerQuestionSchema>;

/** A device whose next note failed to apply; see the `failed` wait. */
export const FailedDeviceSchema = strictObject({
  detail: string(),
  deviceId: NonEmptyShortText,
});
export type FailedDevice = InferOutput<typeof FailedDeviceSchema>;

export const NotesForOwnerResponseSchema = strictObject({
  failedDevices: array(FailedDeviceSchema),
  questions: array(OwnerQuestionSchema),
  writing: WritingStateSchema,
});
export type NotesForOwnerResponse = InferOutput<typeof NotesForOwnerResponseSchema>;

/** An owner's word on a waiting note: apply it, or set it aside unapplied. */
export const NoteDecisionRequestSchema = strictObject({
  decision: picklist(OWNER_DECISIONS),
  opId: OpIdSchema,
});
export type NoteDecisionRequest = InferOutput<typeof NoteDecisionRequestSchema>;
