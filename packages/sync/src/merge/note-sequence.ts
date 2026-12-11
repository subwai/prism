export type NoteSequenceCheck =
  /** The device's next note: apply it now. */
  | { kind: 'next' }
  /** Applied before: a note sent again after a dropped connection. Count it once and drop it. */
  | { kind: 'already-applied' }
  /**
   * An earlier note from the same device hasn't arrived yet. Keep this one, and apply nothing
   * from that device past the gap until the missing notes come.
   */
  | { kind: 'waiting-for-earlier'; missingFrom: number };

/**
 * Checks where a note falls in its device's run of notes. Each device numbers its notes 1, 2,
 * 3… with no gaps, and the primary applies only an unbroken run, so a late or resent note is
 * never applied twice or out of order.
 */
export function checkNoteSequence(options: {
  /** The highest sequence number applied from the note's device, or 0 if none was. */
  lastAppliedSequence: number;
  /** The note's own sequence number. */
  sequence: number;
}): NoteSequenceCheck {
  const { lastAppliedSequence, sequence } = options;
  if (sequence <= lastAppliedSequence) {
    return { kind: 'already-applied' };
  }
  if (sequence > lastAppliedSequence + 1) {
    return { kind: 'waiting-for-earlier', missingFrom: lastAppliedSequence + 1 };
  }
  return { kind: 'next' };
}
