import { FolderStates, isDue, wasCheckedBefore } from '#indexer/folder-states';
import type { FolderRead } from '#indexer/index-run';
import { entryId } from '#library/__tests__/entry-id';
import type { FolderTimes } from '@prism/catalog';
import { expect, test } from 'vitest';

const FAILED: FolderRead = { error: 'EACCES', errors: [], missing: false, subfolders: [] };
const TIMES: FolderTimes = { changedMs: 1, inode: '7', modifiedMs: 1 };

/** Folder states holding `ids`, each to check with `TIMES`. */
function statesOf(...ids: string[]) {
  const states = new FolderStates();
  states.add(
    ids.map((folderId) => ({ folderId, readMs: 1, times: TIMES })),
    () => ({ kind: 'to check' }),
  );
  return states;
}

test('folders listed are added once, in the state given, with their folder times', () => {
  const states = statesOf('Trips');
  expect(states.stateOf('Trips')).toEqual({ kind: 'to check' });
  expect(states.timesOf('Trips')).toEqual(TIMES);
  expect(
    states.add([{ folderId: 'Trips', readMs: null, times: null }], () => ({ kind: 'to read' })),
  ).toEqual([]);
  expect(states.timesOf('Trips')).toEqual(TIMES);
  expect(states.addFound(entryId('Trips/Beach'))).toBe(true);
  expect(states.stateOf(entryId('Trips/Beach'))).toEqual({ kind: 'to read' });
  expect(states.addFound(entryId('Trips/Beach'))).toBe(false);
});

test('a folder to check or to read is due, and one checked, read or failed is not', () => {
  expect(isDue({ kind: 'to check' })).toBe(true);
  expect(isDue({ kind: 'to read' })).toBe(true);
  expect(isDue({ checkedAt: { ms: 1 }, kind: 'checked' })).toBe(false);
  expect(isDue({ kind: 'read' })).toBe(false);
  expect(isDue({ kind: 'failed', read: FAILED })).toBe(false);
  expect(isDue()).toBe(false);
});

test('a check marks a folder checked, unless it was marked to read or read meanwhile', () => {
  const states = statesOf('Trips', 'Album', 'Kids');
  states.markChecked('Trips', { ms: 5 });
  expect(states.stateOf('Trips')).toEqual({ checkedAt: { ms: 5 }, kind: 'checked' });
  states.markToRead(['Album']);
  states.markChecked('Album', { ms: 5 });
  expect(states.stateOf('Album')).toEqual({ kind: 'to read' });
  states.markRead('Kids', TIMES, 3);
  states.markChecked('Kids', { ms: 5 });
  expect(states.isRead('Kids')).toBe(true);
});

test('a read keeps the folder times and read time it found', () => {
  const states = statesOf('Trips');
  const later = { ...TIMES, modifiedMs: 2 };
  states.markRead('Trips', later, 9);
  expect(states.timesOf('Trips')).toEqual(later);
  expect(states.readMsOf('Trips')).toBe(9);
});

test('forgetting marks folders to check again; one to read or failed is read', () => {
  const states = statesOf('Trips', 'Album', 'Kids');
  states.markRead('Trips', TIMES, 3);
  states.markToRead(['Album']);
  states.markFailed('Kids', FAILED);
  states.forget();
  expect(states.stateOf('Trips')).toEqual({ kind: 'to check' });
  expect(states.stateOf('Album')).toEqual({ kind: 'to read' });
  expect(states.stateOf('Kids')).toEqual({ kind: 'to read' });
});

test('a folder marked again while it is read is noted, so that read is not complete', () => {
  const states = statesOf('Album');
  states.startRead('Album');
  states.markToRead(['Album']);
  expect(states.wasForgottenDuringRead('Album')).toBe(true);
  states.endRead('Album');

  // The next read starts afresh.
  states.startRead('Album');
  expect(states.wasForgottenDuringRead('Album')).toBe(false);
  // It reads the folder in full already, so marking it to read again leaves it complete.
  states.markToRead(['Album']);
  expect(states.wasForgottenDuringRead('Album')).toBe(false);
});

test('a failure forgets the folder times, and is kept until it is cleared, which says it was there', () => {
  const states = statesOf('Album');
  states.markFailed('Album', FAILED);
  expect(states.failureOf('Album')).toBe(FAILED);
  expect(states.timesOf('Album')).toBeNull();
  expect(states.clearFailure('Album')).toBe(true);
  expect(states.failureOf('Album')).toBeUndefined();
  expect(states.clearFailure('Album')).toBe(false);
});

test('forgetting a folder forgets every folder inside it, and no other', () => {
  const states = statesOf();
  for (const id of ['Trips', entryId('Trips/Beach'), 'Trips2']) {
    states.markRead(id, TIMES, 1);
  }
  states.forgetInside('Trips');
  expect(states.isRead('Trips')).toBe(false);
  expect(states.isRead(entryId('Trips/Beach'))).toBe(false);
  expect(states.isRead('Trips2')).toBe(true);
});

test('a move keeps what was known inside the folder under the new IDs, but not failures', () => {
  const states = statesOf();
  states.markRead('Trips', TIMES, 1);
  states.markChecked(entryId('Trips/Beach'), { ms: 5 });
  states.markFailed(entryId('Trips/Locked'), FAILED);
  states.moved('Trips', 'Holidays');
  expect(states.isRead('Holidays')).toBe(true);
  expect(states.stateOf(entryId('Holidays/Beach'))).toEqual({
    checkedAt: { ms: 5 },
    kind: 'checked',
  });
  expect(states.stateOf(entryId('Holidays/Locked'))).toEqual({ kind: 'to read' });
  expect(states.stateOf('Trips')).toBeUndefined();
});

test('a folder counts as checked before a time only if its look counts from before it', () => {
  expect(wasCheckedBefore({ checkedAt: { ms: 5 }, kind: 'checked' }, 6)).toBe(true);
  expect(wasCheckedBefore({ checkedAt: { ms: 6 }, kind: 'checked' }, 6)).toBe(false);
  // A pass still under way checked it, so it is as fresh as the pass.
  expect(wasCheckedBefore({ checkedAt: { ms: null }, kind: 'checked' }, 6)).toBe(false);
  expect(wasCheckedBefore({ kind: 'read' }, 6)).toBe(false);
  expect(wasCheckedBefore(undefined, 6)).toBe(false);
});
