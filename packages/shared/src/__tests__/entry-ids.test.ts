import {
  depthOf,
  idsAbove,
  idsWithin,
  isInsideAny,
  isInsideFolder,
  isInsideLibrary,
  joinEntryId,
  movedId,
  nameOf,
  parentIdOf,
  placeOf,
} from '#entry-ids';
import { describe, expect, test } from 'vitest';

describe('taking an ID apart', () => {
  test('an entry at the top is in the library’s own folder', () => {
    expect(placeOf('beach.jpg')).toEqual({ name: 'beach.jpg', parentId: '.' });
    expect(joinEntryId('.', 'beach.jpg')).toBe('beach.jpg');
  });

  test('names are joined with `/` however deep', () => {
    expect(joinEntryId('2019/Beach', 'IMG_1.jpg')).toBe('2019/Beach/IMG_1.jpg');
    expect(parentIdOf('2019/Beach/IMG_1.jpg')).toBe('2019/Beach');
    expect(nameOf('2019/Beach/IMG_1.jpg')).toBe('IMG_1.jpg');
  });

  test('a `\\` is part of a name, as a Mac’s names may hold one', () => {
    expect(placeOf(String.raw`Trips\2019/a\b.jpg`)).toEqual({
      name: String.raw`a\b.jpg`,
      parentId: String.raw`Trips\2019`,
    });
    expect(depthOf(String.raw`Trips\2019`)).toBe(1);
    expect(isInsideFolder(String.raw`Trips\2019`, 'Trips')).toBe(false);
  });

  test('depth counts the folders down from the library’s own', () => {
    expect(depthOf('.')).toBe(0);
    expect(depthOf('a')).toBe(1);
    expect(depthOf('a/b/c.jpg')).toBe(3);
  });

  test('the folders above an entry, nearest first, end at the library’s folder', () => {
    expect(idsAbove('.')).toEqual([]);
    expect(idsAbove('a.jpg')).toEqual(['.']);
    expect(idsAbove('a/b/c.jpg')).toEqual(['a/b', 'a', '.']);
  });
});

describe('folders and what is inside them', () => {
  test('inside a folder means below it, not beside it with a longer name', () => {
    expect(isInsideFolder('Trips/a.jpg', 'Trips')).toBe(true);
    expect(isInsideFolder('Trips/Rome/a.jpg', 'Trips')).toBe(true);
    expect(isInsideFolder('Trips', 'Trips')).toBe(false);
    expect(isInsideFolder('Trips 2/a.jpg', 'Trips')).toBe(false);
  });

  test('everything is inside the library’s own folder, but it', () => {
    expect(isInsideFolder('Trips', '.')).toBe(true);
    expect(isInsideFolder('.', '.')).toBe(false);
  });

  test('a move takes what is inside the folder with it', () => {
    expect(movedId('Trips', 'Trips', 'Holidays')).toBe('Holidays');
    expect(movedId('Trips/Rome/Day 1', 'Trips', 'Holidays')).toBe('Holidays/Rome/Day 1');
    expect(movedId('Trips 2/Rome', 'Trips', 'Holidays')).toBe('Trips 2/Rome');
  });

  test('the IDs within a folder are it and those inside it', () => {
    expect(idsWithin('Trips', ['Trips', 'Trips/a.jpg', 'Trips 2', 'b.jpg'])).toEqual([
      'Trips',
      'Trips/a.jpg',
    ]);
  });

  test('inside any of a set of folders', () => {
    const folders = new Set(['Trips/Rome']);
    expect(isInsideAny(folders, 'Trips/Rome/Day 1/a.jpg')).toBe(true);
    expect(isInsideAny(folders, 'Trips/Rome')).toBe(false);
    expect(isInsideAny(folders, 'Trips/Roma/a.jpg')).toBe(false);
  });
});

test('only an ID in normal form, inside the library, is inside it', () => {
  for (const id of ['.', 'a', 'a/b.jpg', String.raw`a\b`, '..a', 'a..']) {
    expect(isInsideLibrary(id), id).toBe(true);
  }
  for (const id of ['', '..', '../a', 'a/../b', './a', 'a/./b', '/a', 'a/', 'a//b']) {
    expect(isInsideLibrary(id), id).toBe(false);
  }
});
