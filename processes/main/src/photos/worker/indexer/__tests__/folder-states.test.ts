import { FolderStates } from '#photos/worker/indexer/folder-states';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import { expect, test } from 'vitest';

const FAILED: FolderRead = { error: 'EACCES', errors: [], missing: false, subfolders: [] };

test('a folder checked or read is known until it is forgotten', () => {
  const states = new FolderStates();
  states.markChecked('Trips', 5);
  states.markRead('Album');
  expect(states.stateOf('Trips')).toEqual({ checkedMs: 5, kind: 'checked' });
  expect(states.isRead('Album')).toBe(true);

  states.forget(['Trips']);
  expect(states.stateOf('Trips')).toBeUndefined();
  states.forget();
  expect(states.stateOf('Album')).toBeUndefined();
});

test('a check does not undo a read', () => {
  const states = new FolderStates();
  states.markRead('Album');
  states.markChecked('Album', 5);
  expect(states.isRead('Album')).toBe(true);
});

test('a folder forgotten while it is read is noted, so that read is not complete', () => {
  const states = new FolderStates();
  states.startRead('Album');
  states.forget(['Album']);
  expect(states.wasForgottenDuringRead('Album')).toBe(true);
  states.endRead('Album');

  // The next read starts afresh.
  states.startRead('Album');
  expect(states.wasForgottenDuringRead('Album')).toBe(false);
});

test('a failure is kept until it is cleared, which says it was there', () => {
  const states = new FolderStates();
  states.markFailed('Album', FAILED);
  expect(states.failureOf('Album')).toBe(FAILED);
  expect(states.clearFailure('Album')).toBe(true);
  expect(states.failureOf('Album')).toBeUndefined();
  expect(states.clearFailure('Album')).toBe(false);
});

test('forgetting a folder forgets every folder inside it, and no other', () => {
  const states = new FolderStates();
  for (const id of ['Trips', 'Trips/Beach', 'Trips2']) {
    states.markRead(id);
  }
  states.forgetInside('Trips');
  expect(states.isRead('Trips')).toBe(false);
  expect(states.isRead('Trips/Beach')).toBe(false);
  expect(states.isRead('Trips2')).toBe(true);
});

test('a move keeps what was known inside the folder under the new IDs, but not failures', () => {
  const states = new FolderStates();
  states.markRead('Trips');
  states.markChecked('Trips/Beach', 5);
  states.markFailed('Trips/Locked', FAILED);
  states.moved('Trips', 'Holidays');
  expect(states.isRead('Holidays')).toBe(true);
  expect(states.stateOf('Holidays/Beach')).toEqual({ checkedMs: 5, kind: 'checked' });
  expect(states.stateOf('Holidays/Locked')).toBeUndefined();
  expect(states.stateOf('Trips')).toBeUndefined();
});
