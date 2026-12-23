import { readLastLibrary } from '#photos/main/remembered/last-library';
import { expect, test } from 'vitest';

test('reads back a folder and a host library', () => {
  const folder = { kind: 'folder', root: '/Volumes/Photos' };
  const host = { hostId: 'host-1', kind: 'host', libraryId: 'library-1' };
  expect(readLastLibrary(folder)).toEqual(folder);
  expect(readLastLibrary(host)).toEqual(host);
});

test('reads the folder a version before host libraries kept', () => {
  expect(readLastLibrary({ root: '/Volumes/Photos' })).toEqual({
    kind: 'folder',
    root: '/Volumes/Photos',
  });
});

test.each([undefined, null, 'text', [], {}, { hostId: 'host-1', kind: 'host' }, { kind: 'other' }])(
  'remembers no library from %j',
  (value) => {
    expect(readLastLibrary(value)).toBeUndefined();
  },
);
