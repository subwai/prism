import { openHostDatabase } from '#database/open';
import { findNextNote, finishNoteTurn, keepReceivedNote } from '#notes/device-sequence';
import { createOpId } from '@prism/sync';
import { expect, test } from 'vitest';

const SIGNED = { noteJson: '{}', signature: 'c2ln', signerKey: 'a2V5' };

function noteOf(sequence: number, opId = createOpId()) {
  return { deviceId: 'laptop', opId, receivedAtMs: 0, sequence, signedNote: SIGNED };
}

test('a device’s notes are taken in an unbroken run, whatever order they arrive in', () => {
  const db = openHostDatabase(':memory:');
  expect(findNextNote(db, 'laptop')).toEqual({ kind: 'nothing-waiting' });

  expect(keepReceivedNote(db, noteOf(1))).toBe('kept');
  expect(keepReceivedNote(db, noteOf(3))).toBe('kept');
  const first = findNextNote(db, 'laptop');
  expect(first).toMatchObject({ kind: 'next', note: { sequence: 1 } });
  if (first.kind === 'next') {
    finishNoteTurn(db, first.note);
  }

  // Note 3 waits for note 2.
  expect(findNextNote(db, 'laptop')).toEqual({ kind: 'waiting-for-earlier', missingFrom: 2 });
  expect(keepReceivedNote(db, noteOf(2))).toBe('kept');
  expect(findNextNote(db, 'laptop')).toMatchObject({ kind: 'next', note: { sequence: 2 } });
});

test('a note sent again counts once, and a second note with a taken number is refused', () => {
  const db = openHostDatabase(':memory:');
  const opId = createOpId();
  expect(keepReceivedNote(db, noteOf(1, opId))).toBe('kept');
  expect(keepReceivedNote(db, noteOf(1, opId))).toBe('already-kept');
  expect(keepReceivedNote(db, noteOf(1))).toBe('sequence-taken');

  const next = findNextNote(db, 'laptop');
  if (next.kind === 'next') {
    finishNoteTurn(db, next.note);
  }
  // Applied and deleted, it is still recognised when it comes again.
  expect(keepReceivedNote(db, noteOf(1, opId))).toBe('already-kept');
  expect(findNextNote(db, 'laptop')).toEqual({ kind: 'nothing-waiting' });
});
