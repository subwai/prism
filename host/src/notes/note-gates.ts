import { type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import { countItemsMoved } from '#notes/applying/item-count';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { checkOwnerGate } from '#notes/owner-confirmation';
import type { StoredNote } from '#repositories/notes';
import {
  acceptReceivedTime,
  CLOCK_START,
  type Note,
  type NoteWait,
  type OwnerQuestion,
} from '@prism/sync';

/** Whether a note may be applied now; see each kind. */
export type GateCheck =
  | { kind: 'go-ahead' }
  /** It waits; an owner can answer `question`, if there is one. */
  | {
      kind: 'held';
      wait: NoteWait;
      question: Pick<OwnerQuestion, 'decisions' | 'itemCount' | 'waiting'> | null;
    }
  /** Its turn ends unapplied, as an owner chose. */
  | { kind: 'ended'; outcome: EditOutcome };

/** What the gates look at. */
export interface GatedNote {
  stored: StoredNote;
  note: Note;
  library: NotesLibrary;
  isWritingPaused: boolean;
  nowMs: number;
}

/**
 * The checks a note passes before it is applied, in order: the host writes; the note's clock is
 * no more than a day ahead of the host's, by the hybrid clock's rule; and it moves or renames no
 * more than about 500 items, unless an owner confirmed it. An owner can set aside a note held by
 * either of the last two.
 */
export function checkNoteGates(gated: GatedNote): GateCheck {
  const { stored, note, library, isWritingPaused, nowMs } = gated;
  if (isWritingPaused) {
    return { kind: 'held', question: null, wait: { kind: 'writing-paused' } };
  }
  const aheadByMs = clockAheadBy(note, nowMs);
  if (aheadByMs !== null) {
    if (stored.ownerDecision === 'set-aside') {
      return ended(setAside('by-owner', 'An owner set it aside: its clock was too far ahead.'));
    }
    return {
      kind: 'held',
      // Applied, it would beat every later edit of the same value until its time came.
      question: { decisions: ['set-aside'], itemCount: 0, waiting: 'clock-too-far-ahead' },
      wait: { aheadByMs, kind: 'clock-too-far-ahead', opId: note.opId },
    };
  }
  const gate = checkOwnerGate({
    itemCount: countItemsMoved(library, note.edit),
    ownerDecision: stored.ownerDecision,
  });
  switch (gate.kind) {
    case 'go-ahead': {
      return { kind: 'go-ahead' };
    }
    case 'set-aside-by-owner': {
      return ended(setAside('by-owner', 'An owner chose not to apply it.'));
    }
    case 'waiting-for-owner': {
      const { itemCount } = gate;
      return {
        kind: 'held',
        question: { decisions: ['apply', 'set-aside'], itemCount, waiting: 'too-many-items' },
        wait: { itemCount, kind: 'waiting-for-owner', opId: note.opId },
      };
    }
    default: {
      return gate satisfies never;
    }
  }
}

/**
 * How far the note's clock is ahead of the host's wall clock at `nowMs`, in whole milliseconds, if
 * it is more than the hybrid clock accepts (a day); `null` if it is within that.
 */
export function clockAheadBy(note: Note, nowMs: number): number | null {
  const clock = acceptReceivedTime({ last: CLOCK_START, received: note.clock, wallNowMs: nowMs });
  return clock.kind === 'too-far-ahead' ? Math.round(clock.aheadByMs) : null;
}

function ended(outcome: EditOutcome): GateCheck {
  return { kind: 'ended', outcome };
}
